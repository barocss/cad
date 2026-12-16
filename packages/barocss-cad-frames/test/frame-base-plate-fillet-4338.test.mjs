import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { buildFrameBasePlate } from '../src/index.ts';

test('#4338: buildFrameBasePlate refuses cornerRadius that interferes with 4-bolt holes', () => {
  const fail = (code, msg) => {
    const e = new Error(`[${code}] ${msg}`);
    e.code = code;
    throw e;
  };
  const frame = {
    origin: [0, 0, 0],
    normal: [0, 0, 1],
    uAxis: [1, 0, 0],
    vAxis: [0, 1, 0],
    basisX: [1, 0, 0],
    basisY: [0, 1, 0],
    vSign: 1,
    cardinalAxis: 'z',
    cardinalSign: 1,
    faces: [],
  };

  // Oversized cornerRadius=25 cuts through the 4 bolt holes (margin=10, Ø12) -> must refuse
  assert.throws(
    () => buildFrameBasePlate(frame, {
      center: [0, 0],
      width: 80,
      length: 80,
      thickness: 10,
      cornerRadius: 25,
      boltPattern: '4-bolt',
      boltHoleDiameter: 12,
      boltMargin: 10,
      angleDeg: 0,
      embed: 0,
    }, 'bp_bad', fail),
    err => err.code === 'PARAMETER' && /cornerRadius/i.test(err.message),
  );

  // Valid cornerRadius=10 preserves all 4 closed bolt holes (5 loops on top face)
  const bpOk = buildFrameBasePlate(frame, {
    center: [0, 0],
    width: 80,
    length: 80,
    thickness: 10,
    cornerRadius: 10,
    boltPattern: '4-bolt',
    boltHoleDiameter: 12,
    boltMargin: 15,
    angleDeg: 0,
    embed: 0,
  }, 'bp_ok', fail);
  assert.equal(checkBrep(bpOk, { strict: true }).valid, true);
  const topFaces = bpOk.faces.filter(f => f.surface.controlPoints.flat().every(p => Math.abs(p[2] - 10) < 1e-4));
  assert.equal(topFaces.length, 1);
  assert.equal(topFaces[0].loops.length, 5, 'top face must retain outer loop + 4 closed bolt holes');
});
