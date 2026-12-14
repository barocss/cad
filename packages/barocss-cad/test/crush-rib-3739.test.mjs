import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CrushRibError,
  brepMassProperties,
  buildSingleCrushRibBrep,
  checkBrep,
  evaluateCadPart,
} from '../dist/index.js';

function makeBoss(outerR, boreR, height) {
  return [
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: outerR,
      holes: [[{ kind: 'arc', start: [boreR, 0], center: [0, 0], direction: 'ccw' }]],
    },
    { id: 'boss', kind: 'extrude', sketch: 'sk', height },
  ];
}

test('(a) pointed & flat crush ribs keep constant embedded width w without outer-wall breakthrough or neighbor overlap (#3739)', () => {
  const R = 10;
  const wall = 3;
  const outerR = R + wall; // 13 mm
  const h = 0.1;
  const w = 4.0;
  const count = 6;
  const embed = 0.45;

  for (const profile of ['pointed', 'flat']) {
    const single = buildSingleCrushRibBrep({
      id: `single_${profile}`,
      boreRadius: R,
      height: h,
      width: w,
      embed,
      z0: 1,
      z1: 11,
      leadIn: 1.0,
      end: '+',
      profile,
      theta: 0,
    });
    assert.equal(checkBrep(single, { strict: true }).valid, true);
    const maxR = Math.max(...single.vertices.map(v => Math.hypot(v.point[0], v.point[1])));
    const expectedCornerR = Math.hypot(R + embed, w / 2); // ~10.64 mm, far below 13 mm outer wall
    assert.ok(
      maxR <= expectedCornerR + 1e-6 && maxR < outerR - 2.0,
      `${profile} max radial ${maxR.toFixed(3)} mm must stay near ${expectedCornerR.toFixed(3)} mm (well inside ${outerR} mm wall)`,
    );
    const maxHalfAngle = Math.max(...single.vertices.map(v => Math.abs(Math.atan2(v.point[1], v.point[0]))));
    assert.ok(
      maxHalfAngle < Math.PI / count,
      `${profile} half-angle ${maxHalfAngle.toFixed(4)} rad must stay strictly below sector half-angle ${(Math.PI / count).toFixed(4)} rad`,
    );

    // Full end-to-end union onto thin-walled boss (OD=26, ID=20, wall=3 mm)
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        ...makeBoss(outerR, R, 12),
        {
          id: 'cr',
          kind: 'crush-rib',
          target: 'boss',
          face: 'boss.hole0.side0',
          count,
          profile,
          height: h,
          width: w,
          leadIn: 1.0,
          startOffset: 0.5,
        },
      ],
    });
    const out = res.outputs.find(o => o.id === 'cr');
    assert.ok(out, `expected cr output for ${profile}`);
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    const bossMaxR = Math.max(...out.brep.vertices.map(v => Math.hypot(v.point[0], v.point[1])));
    assert.ok(
      bossMaxR <= outerR + 1e-3,
      `${profile} crush ribs pierced outer boss wall: maxR=${bossMaxR.toFixed(4)} > ${outerR}`,
    );
    const baseVol = Math.PI * (outerR * outerR - R * R) * 12;
    assert.ok(brepMassProperties(out.brep, 1).volume > baseVol, `${profile} ribs must add positive volume`);
  }
});

test('(b) tight R=2, count=6, h=0.2, w=1.6 succeeds without adjacent-rib collision and rejects overlapping widths (#3739)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...makeBoss(4.5, 2, 10),
      {
        id: 'cr_tight',
        kind: 'crush-rib',
        target: 'boss',
        face: 'boss.hole0.side0',
        count: 6,
        profile: 'pointed',
        height: 0.2,
        width: 1.6,
        leadIn: 0.8,
        startOffset: 0.5,
      },
    ],
  });
  const out = res.outputs.find(o => o.id === 'cr_tight');
  assert.ok(out);
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const maxR = Math.max(...out.brep.vertices.map(v => Math.hypot(v.point[0], v.point[1])));
  assert.ok(maxR <= 4.5 + 1e-3, `tight R=2 ribs must stay inside 4.5 mm boss OD, got ${maxR}`);

  // Width >= circumPitch * 0.85 (~1.78 mm) must be refused
  assert.throws(() => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...makeBoss(4.5, 2, 10),
      {
        id: 'cr_overlap',
        kind: 'crush-rib',
        target: 'boss',
        face: 'boss.hole0.side0',
        count: 6,
        profile: 'pointed',
        height: 0.2,
        width: 1.85,
        leadIn: 0.8,
      },
    ],
  }), /overlaps/i);
});

test('(c) buildSingleCrushRibBrep rejects invalid embed and non-finite inputs with CrushRibError(PARAMETER) (#3739)', () => {
  const base = {
    id: 'bad_rib',
    boreRadius: 6,
    height: 0.4,
    width: 1.0,
    embed: 0.25,
    z0: 0,
    z1: 10,
    leadIn: 1.0,
    end: '+',
    profile: 'pointed',
    theta: 0,
  };

  for (const badEmbed of [0, 0.01, 0.02, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => buildSingleCrushRibBrep({ ...base, embed: badEmbed }),
      err => err instanceof CrushRibError && err.refusal === 'PARAMETER',
      `expected PARAMETER error for embed=${badEmbed}`,
    );
  }
  for (const overrides of [
    { theta: Number.NaN },
    { theta: Number.POSITIVE_INFINITY },
    { z0: Number.NEGATIVE_INFINITY },
    { z1: Number.POSITIVE_INFINITY },
    { leadIn: Number.NaN },
    { embed: 0, leadIn: 0 },
  ]) {
    assert.throws(
      () => buildSingleCrushRibBrep({ ...base, ...overrides }),
      err => err instanceof CrushRibError && err.refusal === 'PARAMETER',
      `expected PARAMETER error for ${JSON.stringify(overrides)}`,
    );
  }

  // Minimum valid ramped embed (0.05) and small non-ramped embed (0.01, leadIn=0) both succeed strictly
  const minRamp = buildSingleCrushRibBrep({ ...base, id: 'min_ramp', embed: 0.05 });
  assert.equal(checkBrep(minRamp, { strict: true }).valid, true);
  const noRamp = buildSingleCrushRibBrep({ ...base, id: 'no_ramp', embed: 0.01, leadIn: 0 });
  assert.equal(checkBrep(noRamp, { strict: true }).valid, true);
});

test('(d) capEps end-cap clearance shifts cleanly without shrinking valid 1.0 mm spans or shallow L=1.5 bores (#3739)', () => {
  // 1. L=10, startOffset=0, length=1.0 on both '+' and '-' ends
  for (const end of ['+', '-']) {
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        ...makeBoss(10, 6, 10),
        {
          id: 'cr_edge',
          kind: 'crush-rib',
          target: 'boss',
          face: 'boss.hole0.side0',
          count: 3,
          profile: 'pointed',
          height: 0.4,
          width: 1.0,
          startOffset: 0,
          length: 1.0,
          leadIn: 0.3,
          end,
        },
      ],
    });
    const out = res.outputs.find(o => o.id === 'cr_edge');
    assert.ok(out, `expected cr_edge output for end=${end}`);
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.ok(out.crushRib.length >= 1.0 - 1e-4, `expected length >= 1.0, got ${out.crushRib.length}`);
  }

  // 2. Shallow bore L=1.5 with default startOffset=0.5 & default length
  const shallow = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...makeBoss(10, 6, 1.5),
      {
        id: 'cr_shallow',
        kind: 'crush-rib',
        target: 'boss',
        face: 'boss.hole0.side0',
        count: 3,
        profile: 'pointed',
        height: 0.4,
      },
    ],
  });
  const outShallow = shallow.outputs.find(o => o.id === 'cr_shallow');
  assert.ok(outShallow, 'expected cr_shallow output on L=1.5 bore with default params');
  assert.equal(checkBrep(outShallow.brep, { strict: true }).valid, true);
  assert.ok(outShallow.crushRib.length >= 1.0 - 1e-4, `expected shallow length >= 1.0, got ${outShallow.crushRib.length}`);
});
