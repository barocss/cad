import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, brepMassProperties } from '../dist/index.js';

function makePlatePart(extraFeature) {
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
      extraFeature,
    ],
  };
}

function exactKeyholeArea(headDiameter, neckWidth, slotLength) {
  const rH = headDiameter / 2;
  const rN = neckWidth / 2;
  const xInt = Math.sqrt(rH * rH - rN * rN);
  const theta = Math.asin(rN / rH);
  return rH * rH * (Math.PI - theta) + rN * (2 * slotLength - xInt) + 0.5 * Math.PI * rN * rN;
}

test('keyhole-slot through style cuts exact analytical volume and passes strict B-Rep (#2814)', () => {
  const part = makePlatePart({
    id: 'kh1',
    kind: 'keyhole-slot',
    target: 'plate',
    face: 'plate.top',
    center: [-6, 0],
    style: 'through',
    headDiameter: 10,
    neckWidth: 5,
    slotLength: 14,
    angle: 0,
  });
  const res = evaluateCadPart(part);
  const brep = res.outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);

  const plateVol = 60 * 40 * 8;
  const cutVol = exactKeyholeArea(10, 5, 14) * 8;
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(vol - (plateVol - cutVol)) < 1e-2, `expected ~${(plateVol - cutVol).toFixed(3)}, got ${vol.toFixed(3)}`);
});

test('keyhole-slot stepped style adds recessed head clearance undercut behind locking ledge (#2814)', () => {
  const part = makePlatePart({
    id: 'kh2',
    kind: 'keyhole-slot',
    target: 'plate',
    face: 'plate.top',
    center: [-4, -6],
    style: 'stepped',
    headDiameter: 12,
    neckWidth: 6,
    slotLength: 15,
    ledgeThickness: 2.5,
    angle: 90,
  });
  const res = evaluateCadPart(part);
  const brep = res.outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);

  const plateVol = 60 * 40 * 8;
  const rH = 6;
  const keyholeArea = exactKeyholeArea(12, 6, 15);
  const stadiumArea = Math.PI * rH * rH + 15 * 12;
  const expectedCut = keyholeArea * 2.5 + stadiumArea * (8 - 2.5);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(vol - (plateVol - expectedCut)) < 1e-2, `expected ~${(plateVol - expectedCut).toFixed(3)}, got ${vol.toFixed(3)}`);
});

test('keyhole-slot blind depth cuts partial pocket cleanly on angled vertical face (#2814)', () => {
  const part = makePlatePart({
    id: 'kh3',
    kind: 'keyhole-slot',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    style: 'through',
    headDiameter: 9,
    neckWidth: 4.5,
    slotLength: 12,
    depth: 4,
    angle: 45,
  });
  const res = evaluateCadPart(part);
  const brep = res.outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);

  const plateVol = 60 * 40 * 8;
  const cutVol = exactKeyholeArea(9, 4.5, 12) * 4;
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(vol - (plateVol - cutVol)) < 1e-2, `expected ~${(plateVol - cutVol).toFixed(3)}, got ${vol.toFixed(3)}`);
});

test('keyhole-slot rejects invalid neckWidth >= headDiameter or short slotLength cleanly (#2814)', () => {
  assert.throws(() => evaluateCadPart(makePlatePart({
    id: 'kh_bad1',
    kind: 'keyhole-slot',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    headDiameter: 8,
    neckWidth: 8,
    slotLength: 12,
  })), /neckWidth/);

  assert.throws(() => evaluateCadPart(makePlatePart({
    id: 'kh_bad2',
    kind: 'keyhole-slot',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    headDiameter: 10,
    neckWidth: 4,
    slotLength: 3,
  })), /slotLength/);
});
