import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadFramesOperations } from '../src/index.ts';
registerCadFramesOperations();

function evalFrame(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'col',
        kind: 'frame-member',
        start: [0, 0, 0],
        end: [0, 0, 120],
        section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 4 },
      },
      ...features,
    ],
  });
}

test('frame-lug single lifting ear creates exact separate weldment body with strict B-Rep (#2801)', () => {
  const res = evalFrame([
    {
      id: 'lug',
      kind: 'frame-lug',
      target: 'col',
      face: 'col.end',
      center: [0, 0],
      style: 'single',
      width: 24,
      height: 20,
      thickness: 6,
      holeDiameter: 10,
      angle: 0,
      join: false,
    },
  ]);
  // Separate weldment body: member + lug = 2 outputs.
  assert.equal(res.outputs.length, 2);
  const lugOut = res.outputs[1];
  assert.ok(lugOut?.brep, 'expected lug brep');
  assert.equal(checkBrep(lugOut.brep, { strict: true }).valid, true);
  // Exact analytical volume = (24 * 20 + 0.5 * pi * 12^2 - pi * 5^2) * 6 = (480 + 72*pi - 25*pi) * 6 = (480 + 47*pi) * 6.
  const expected = (480 + 47 * Math.PI) * 6;
  const vol = brepMassProperties(lugOut.brep, 1).volume;
  assert.ok(Math.abs(vol - expected) < 0.1, `expected single lug volume ${expected.toFixed(2)}, got ${vol.toFixed(2)}`);
});

test('frame-lug clevis creates single watertight twin-ear clevis bracket (#2801)', () => {
  const res = evalFrame([
    {
      id: 'clevis',
      kind: 'frame-lug',
      target: 'col',
      face: 'col.end',
      center: [0, 0],
      style: 'clevis',
      width: 20,
      height: 18,
      thickness: 5,
      holeDiameter: 8,
      clevisGap: 12,
      angle: 30,
      join: false,
    },
  ]);
  assert.equal(res.outputs.length, 2);
  const clevisOut = res.outputs[1];
  assert.ok(clevisOut?.brep);
  assert.equal(checkBrep(clevisOut.brep, { strict: true }).valid, true);
  const vol = brepMassProperties(clevisOut.brep, 1).volume;
  assert.ok(vol > 5000, `expected substantial clevis bracket volume, got ${vol}`);
});

test('frame-lug join=true unions cleanly onto structural solid (#2801)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
      { id: 'post', kind: 'extrude', sketch: 'sk', height: 60 },
      {
        id: 'lug',
        kind: 'frame-lug',
        target: 'post',
        face: 'post.top',
        center: [0, 0],
        style: 'single',
        width: 24,
        height: 20,
        thickness: 6,
        holeDiameter: 10,
        join: true,
      },
    ],
  });
  assert.equal(res.outputs.length, 1);
  assert.equal(checkBrep(res.outputs[0].brep, { strict: true }).valid, true);
  const expected = 40 * 40 * 60 + (480 + 47 * Math.PI) * 6;
  const vol = brepMassProperties(res.outputs[0].brep, 1).volume;
  assert.ok(Math.abs(vol - expected) < 0.2, `expected joined volume ${expected.toFixed(2)}, got ${vol.toFixed(2)}`);
});

test('frame-lug rejects oversized pin hole cleanly (#2801)', () => {
  assert.throws(
    () => evalFrame([
      {
        id: 'lug',
        kind: 'frame-lug',
        target: 'col',
        face: 'col.end',
        center: [0, 0],
        style: 'single',
        width: 12,
        height: 12,
        thickness: 5,
        holeDiameter: 11,
      },
    ]),
    /leaves less than 1 mm radial wall/,
  );
});

test('frame-lug attaches cleanly to round-tube frame members (separate & joined, including oblique axes, #5952)', () => {
  for (const [label, start, end, join] of [
    ['horizontal-separate', [0, 0, 0], [160, 0, 0], false],
    ['horizontal-joined', [0, 0, 0], [160, 0, 0], true],
    ['oblique-separate', [0, 0, 0], [80, 0, 60], false],
  ]) {
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 'tube',
          kind: 'frame-member',
          start,
          end,
          section: { kind: 'round-tube', diameter: 24, wall: 2.5 },
        },
        {
          id: 'lug',
          kind: 'frame-lug',
          target: 'tube',
          face: 'tube.outside',
          center: [0, 0],
          style: 'single',
          width: 20,
          height: 18,
          thickness: 6,
          holeDiameter: 8,
          join,
        },
      ],
    });
    assert.equal(res.outputs.length, join ? 1 : 2, `${label}: unexpected output count`);
    const targetBrep = res.outputs[res.outputs.length - 1].brep;
    assert.ok(targetBrep);
    const check = checkBrep(targetBrep, { strict: true });
    assert.equal(check.valid, true, `${label}: strict checkBrep failed: ${check.issues.join('; ')}`);
    const mp = brepMassProperties(targetBrep, 1);
    assert.ok(mp.volume > 2000, `${label}: unexpected volume ${mp.volume}`);
    if (!join && label === 'horizontal-separate') {
      assert.ok(mp.centroid[2] > 18, `expected +Z outward lug centroid > 18, got ${mp.centroid[2]}`);
    }
  }
});
