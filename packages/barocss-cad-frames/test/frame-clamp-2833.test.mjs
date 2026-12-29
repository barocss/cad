import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, brepMassProperties } from '@barocss/cad';
import { registerCadFramesOperations } from '../src/index.ts';
registerCadFramesOperations();

function evalPart(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
}

test('frame-clamp builds separate DIN 3567 U-strap with two bolt holes and strict B-Rep (#2833)', () => {
  const res = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-50, -30], max: [50, 30] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
    {
      id: 'clamp',
      kind: 'frame-clamp',
      target: 'plate',
      face: 'plate.top',
      center: [0, 0],
      style: 'u-strap',
      tubeDiameter: 20,
      bandWidth: 16,
      thickness: 3,
      earLength: 14,
      boltHoleDiameter: 5.5,
      standoff: 0,
      angle: 0,
      join: false,
    },
  ]);
  assert.equal(res.outputs.length, 2, 'separate weldment clamp should preserve base plate + clamp body');
  const clampBrep = res.outputs[1].brep;
  assert.ok(clampBrep);
  const check = checkBrep(clampBrep, { strict: true });
  assert.equal(check.valid, true, `strict checkBrep failed: ${check.issues.join('; ')}`);
  const vol = brepMassProperties(clampBrep, 1).volume;
  assert.ok(vol > 2500 && vol < 6500, `unexpected clamp volume: ${vol}`);
});

test('frame-clamp builds single-ear P-clip joined onto plate with standoff and 30° rotation (#2833)', () => {
  const res = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-50, -30], max: [50, 30] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
    {
      id: 'clamp',
      kind: 'frame-clamp',
      target: 'plate',
      face: 'plate.top',
      center: [5, 0],
      style: 'p-clip',
      tubeDiameter: 18,
      bandWidth: 14,
      thickness: 3,
      earLength: 14,
      boltHoleDiameter: 5,
      standoff: 4,
      angle: 30,
      join: true,
    },
  ]);
  assert.equal(res.outputs.length, 1, 'joined clamp should union into one solid');
  const brep = res.outputs[0].brep;
  assert.ok(brep);
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `strict checkBrep failed: ${check.issues.join('; ')}`);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(vol > 100 * 60 * 6 + 1500, `expected united volume > plate volume, got ${vol}`);
});

test('frame-clamp refuses oversized boltHoleDiameter cleanly (#2833)', () => {
  assert.throws(
    () =>
      evalPart([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
        { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
        {
          id: 'clamp',
          kind: 'frame-clamp',
          target: 'plate',
          face: 'plate.top',
          center: [0, 0],
          style: 'u-strap',
          tubeDiameter: 20,
          bandWidth: 16,
          thickness: 3,
          earLength: 8,
          boltHoleDiameter: 7,
          join: false,
        },
      ]),
    /boltHoleDiameter/,
  );
});

test('frame-clamp wraps round-tube frame members coaxially across horizontal, vertical, and oblique axes (#5952)', () => {
  for (const [label, start, end, face] of [
    ['horizontal-top', [0, 0, 0], [160, 0, 0], 'tube.outside'],
    ['horizontal-bottom', [0, 0, 0], [160, 0, 0], 'tube.outside@bottom'],
    ['vertical', [0, 0, 0], [0, 0, 160], 'tube.outside'],
    ['oblique', [10, 20, 0], [90, 20, 60], 'tube.outside'],
  ]) {
    const res = evalPart([
      {
        id: 'tube',
        kind: 'frame-member',
        start,
        end,
        section: { kind: 'round-tube', diameter: 24, wall: 2.5 },
      },
      {
        id: 'clamp',
        kind: 'frame-clamp',
        target: 'tube',
        face,
        center: [0, 0],
        style: 'u-strap',
        tubeDiameter: 24,
        bandWidth: 14,
        thickness: 2.5,
        earLength: 16,
        boltHoleDiameter: 6,
        join: false,
      },
    ]);
    assert.equal(res.outputs.length, 2, `${label}: expected tube + clamp`);
    const clampBrep = res.outputs[1].brep;
    assert.ok(clampBrep, `${label}: expected clamp brep`);
    const check = checkBrep(clampBrep, { strict: true });
    assert.equal(check.valid, true, `${label}: strict checkBrep failed: ${check.issues.join('; ')}`);
    const mp = brepMassProperties(clampBrep, 1);
    assert.ok(mp.volume > 2500 && mp.volume < 4500, `${label}: unexpected clamp volume ${mp.volume}`);
    const mid = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2];
    const distToMid = Math.hypot(mp.centroid[0] - mid[0], mp.centroid[1] - mid[1], mp.centroid[2] - mid[2]);
    assert.ok(distToMid < 5, `${label}: expected clamp centroid near tube midpoint (${mid}), got ${mp.centroid}`);
  }

  // R2 (#5952): join=true on round tubes works for BOTH u-strap and p-clip across horizontal, vertical, and oblique axes
  for (const [label, start, end, faceSuffix, style] of [
    ['horizontal u-strap join', [0, 0, 0], [180, 0, 0], '@top', 'u-strap'],
    ['horizontal p-clip join front', [0, 0, 0], [180, 0, 0], '@front', 'p-clip'],
    ['vertical p-clip join left', [0, 0, 0], [0, 0, 180], '@left', 'p-clip'],
    ['oblique u-strap join', [0, 0, 0], [120, 90, 60], '', 'u-strap'],
  ]) {
    const bare = evalPart([
      { kind: 'frame-member', id: 'tube', start, end, section: { kind: 'round-tube', diameter: 24, wall: 2.5 } },
    ]);
    const bareVol = brepMassProperties(bare.outputs[0].brep, 1).volume;

    const joined = evalPart([
      { kind: 'frame-member', id: 'tube', start, end, section: { kind: 'round-tube', diameter: 24, wall: 2.5 } },
      {
        kind: 'frame-clamp',
        id: 'cl',
        target: 'tube',
        face: `tube.outside${faceSuffix}`,
        center: [0, 0],
        style,
        tubeDiameter: 24,
        bandWidth: 14,
        thickness: 2.5,
        earLength: 16,
        boltHoleDiameter: 6,
        join: true,
      },
    ]);
    assert.equal(joined.outputs.length, 1, `${label}: expected single joined body`);
    const jb = joined.outputs[0].brep;
    assert.ok(jb, `${label}: expected joined brep`);
    assert.equal(checkBrep(jb, { strict: true }).valid, true, `${label}: strict checkBrep failed`);
    assert.equal(jb.bodies.length, 1, `${label}: expected 1 manifold body`);
    const jVol = brepMassProperties(jb, 1).volume;
    assert.ok(jVol > bareVol + 1500, `${label}: expected joined volume > ${bareVol.toFixed(1)} + 1500, got ${jVol.toFixed(1)}`);
  }
});
