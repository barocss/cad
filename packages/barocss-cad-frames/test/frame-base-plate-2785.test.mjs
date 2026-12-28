import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadFramesOperations } from '../src/index.ts';
registerCadFramesOperations();

function partOf(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
}

test('frame-base-plate creates a separate bolted weldment foot on a vertical tube member (#2785)', () => {
  const res = partOf([
    {
      id: 'col',
      kind: 'frame-member',
      start: [0, 0, 0],
      end: [0, 0, 120],
      section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 4 },
    },
    {
      id: 'foot',
      kind: 'frame-base-plate',
      target: 'col',
      face: 'col.start',
      center: [0, 0],
      width: 90,
      length: 90,
      thickness: 8,
      cornerRadius: 6,
      boltPattern: '4-bolt',
      boltHoleDiameter: 10,
      boltMargin: 14,
      join: false,
    },
  ]);
  // Separate weldment mode preserves BOTH the structural column and the bolted base plate.
  assert.equal(res.outputs.length, 2);
  const plate = res.outputs[1];
  const report = checkBrep(plate.brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('; '));
  // Expected exact volume: (90*90 - 4*(6*6*(1 - pi/4)) - 4*pi*5^2) * 8
  const expectedArea = 90 * 90 - (4 - Math.PI) * 6 * 6 - 4 * Math.PI * 25;
  const vol = brepMassProperties(plate.brep, 1).volume;
  assert.ok(Math.abs(vol - expectedArea * 8) < 1e-2, `volume ${vol} vs expected ${expectedArea * 8}`);
});

test('frame-base-plate supports 2-bolt, none, rotation, and monolithic join union (#2785)', () => {
  const res2 = partOf([
    {
      id: 'col',
      kind: 'frame-member',
      start: [0, 0, 0],
      end: [0, 0, 100],
      section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 4 },
    },
    {
      id: 'foot',
      kind: 'frame-base-plate',
      target: 'col',
      face: 'col.end',
      center: [0, 0],
      width: 100,
      length: 60,
      thickness: 6,
      cornerRadius: 4,
      boltPattern: '2-bolt',
      boltHoleDiameter: 11,
      boltMargin: 15,
      angle: 15,
      join: true,
    },
  ]);
  assert.equal(res2.outputs.length, 1);
  const report = checkBrep(res2.outputs[0].brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('; '));
});

test('frame-base-plate rejects invalid bolt margin cleanly (#2785)', () => {
  assert.throws(() => partOf([
    {
      id: 'col',
      kind: 'frame-member',
      start: [0, 0, 0],
      end: [0, 0, 100],
      section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 4 },
    },
    {
      id: 'foot',
      kind: 'frame-base-plate',
      target: 'col',
      face: 'col.start',
      center: [0, 0],
      width: 90,
      length: 90,
      thickness: 8,
      boltPattern: '4-bolt',
      boltHoleDiameter: 12,
      boltMargin: 4,
    },
  ]), /boltMargin/);
});

test('frame-base-plate join=true centers cleanly on off-origin columns (x=0, 400, -1200)', () => {
  const plateVol = (90 * 90 - (4 - Math.PI) * 6 * 6 - 4 * Math.PI * 25) * (8 + 0.4);
  const colRes = partOf([{
    id: 'col',
    kind: 'frame-member',
    start: [0, 0, 0],
    end: [0, 0, 120],
    section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 4 },
  }]);
  const colVol = brepMassProperties(colRes.outputs[0].brep, 1).volume;
  const overlapVol = (colVol / 120) * 0.4;
  const expected = colVol + plateVol - overlapVol;

  for (const x of [0, 400, -1200]) {
    const res = partOf([
      {
        id: 'col',
        kind: 'frame-member',
        start: [x, 0, 0],
        end: [x, 0, 120],
        section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 4 },
      },
      {
        id: 'bp',
        kind: 'frame-base-plate',
        target: 'col',
        face: 'col.end',
        center: [0, 0],
        width: 90,
        length: 90,
        thickness: 8,
        cornerRadius: 6,
        boltPattern: '4-bolt',
        boltHoleDiameter: 10,
        boltMargin: 14,
        join: true,
      },
    ]);
    assert.equal(res.outputs.length, 1, `x=${x} must unite into one solid`);
    const chk = checkBrep(res.outputs[0].brep, { strict: true });
    assert.equal(chk.valid, true, `x=${x} strict invalid: ${chk.issues.join('; ')}`);
    const vol = brepMassProperties(res.outputs[0].brep, 1).volume;
    assert.ok(Math.abs(vol - expected) < 0.5, `x=${x} vol=${vol} vs expected=${expected}`);
  }
});
