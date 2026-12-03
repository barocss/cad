import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkOutput,
  evaluateCadPart,
  loadCadPart,
  massPropertiesOf,
  outputOf,
  reevaluate,
  saveCadPart,
} from '../dist/index.js';

const rectSegs = (x0, y0, x1, y1) => [
  { kind: 'line', start: [x0, y0] },
  { kind: 'line', start: [x1, y0] },
  { kind: 'line', start: [x1, y1] },
  { kind: 'line', start: [x0, y1] },
];

const circleSeg = (cx, cy, r) => [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];

test('prismatic extrude supports 4 nested concentric contours (2 hollow walls) + saveCadPart/loadCadPart round-trip', () => {
  // Concentric rectangles simulating a 20x10 source offset outward 3x by 4mm (or innermost 20x10 + 3 outer walls -> 4 rings:
  // outer R3 = [-12,-12]..[32,22] (44x34), hole H2 = [-8,-8]..[28,18] (36x26),
  // island R1 = [-4,-4]..[24,14] (28x18), hole H0 = [0,0]..[20,10] (20x10))
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { h: 5 },
    features: [
      {
        id: 'sk1',
        kind: 'sketch',
        profile: 'loop',
        segments: rectSegs(-12, -12, 32, 22),
        regions: [rectSegs(-4, -4, 24, 14)],
        holes: [rectSegs(-8, -8, 28, 18), rectSegs(0, 0, 20, 10)],
        sideTags: {
          outer: ['o0', 'o1', 'o2', 'o3'],
          regions: [['r0', 'r1', 'r2', 'r3']],
          holes: [['h00', 'h01', 'h02', 'h03'], ['h10', 'h11', 'h12', 'h13']],
        },
      },
      { id: 'ext1', kind: 'extrude', sketch: 'sk1', height: { parameter: 'h' } },
    ],
  };

  const snap = evaluateCadPart(doc);
  const body = outputOf(snap, 'ext1');
  const check = checkOutput(body);
  assert.equal(check.valid, true, check.issues[0]);

  const expectedVolume = ((44 * 34 - 36 * 26) + (28 * 18 - 20 * 10)) * 5;
  const vol = massPropertiesOf(body).volume;
  assert.ok(Math.abs(vol - expectedVolume) < 1e-6, `volume ${vol} vs ${expectedVolume}`);

  // Persistent side tags survive on both walls
  const faceNames = new Set(body.brep.faces.map(f => f.name));
  assert.ok(faceNames.has('ext1.side[o0]'));
  assert.ok(faceNames.has('ext1.side[r0]'));
  assert.ok(faceNames.has('ext1.side[h00]'));
  assert.ok(faceNames.has('ext1.side[h10]'));

  // saveCadPart -> loadCadPart round-trip
  const reloaded = loadCadPart(saveCadPart(snap));
  const reloadedBody = outputOf(reloaded, 'ext1');
  assert.equal(checkOutput(reloadedBody).valid, true);
  assert.ok(Math.abs(massPropertiesOf(reloadedBody).volume - expectedVolume) < 1e-6);

  // reevaluate height parameter
  const taller = reevaluate(reloaded, { parameters: { h: 10 } });
  const tallerVol = massPropertiesOf(outputOf(taller, 'ext1')).volume;
  assert.ok(Math.abs(tallerVol - expectedVolume * 2) < 1e-6);
});

test('prismatic extrude supports 3 concentric circular loops (outer ring wall + inner solid core)', () => {
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk1',
        kind: 'sketch',
        profile: 'loop',
        segments: circleSeg(0, 0, 18),
        regions: [circleSeg(0, 0, 10)],
        holes: [circleSeg(0, 0, 14)],
      },
      { id: 'ext1', kind: 'extrude', sketch: 'sk1', height: 6 },
    ],
  };

  const snap = evaluateCadPart(doc);
  const body = outputOf(snap, 'ext1');
  assert.equal(checkOutput(body).valid, true);
  const expectedVolume = Math.PI * (18 * 18 - 14 * 14 + 10 * 10) * 6;
  const vol = massPropertiesOf(body).volume;
  assert.ok(Math.abs(vol - expectedVolume) < 1e-5, `volume ${vol} vs ${expectedVolume}`);
});
