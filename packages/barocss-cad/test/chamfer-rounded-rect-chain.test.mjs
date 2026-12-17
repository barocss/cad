import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  tessellateBrep,
} from '../dist/index.js';

const roundedRectSegments = [
  { kind: 'line', start: [4, 0] },
  { kind: 'arc', start: [36, 0], center: [36, 4], direction: 'ccw' },
  { kind: 'line', start: [40, 4] },
  { kind: 'arc', start: [40, 17], center: [36, 17], direction: 'ccw' },
  { kind: 'line', start: [36, 21] },
  { kind: 'arc', start: [4, 21], center: [4, 17], direction: 'ccw' },
  { kind: 'line', start: [0, 17] },
  { kind: 'arc', start: [0, 4], center: [4, 4], direction: 'ccw' },
];

const baseFeatures = [
  { id: 'sk', kind: 'sketch', profile: 'loop', segments: roundedRectSegments },
  { id: 'ext', kind: 'extrude', sketch: 'sk', height: 10 },
];

test('rounded-rectangle top chamfer promotes tangent straight+arc partial selections without pre-notching corner cylinders (#4198)', () => {
  const baseBrep = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: baseFeatures,
  }).outputs[0].brep;
  const baseVol = brepMassProperties(baseBrep, 1).volume;
  assert.ok(Math.abs(baseVol - 8262.6548) < 0.05, `unexpected base volume ${baseVol}`);

  const topEdges = baseBrep.edges
    .filter(e => e.name?.includes('ext.top'))
    .map(e => e.name);
  assert.equal(topEdges.length, 8);

  const partialSelections = [
    ['adjacent line + arc', ['ext.side0|ext.top', 'ext.side1|ext.top']],
    ['arc + two adjacent lines', ['ext.side7|ext.top', 'ext.side0|ext.top', 'ext.side1|ext.top']],
    ['opposite straight lines + one arc', ['ext.side0|ext.top', 'ext.side1|ext.top', 'ext.side4|ext.top']],
    ['full 8-edge top loop', topEdges],
  ];

  for (const [label, edges] of partialSelections) {
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        ...baseFeatures,
        { id: 'ch', kind: 'chamfer', target: 'ext', edges, distance: 1.5 },
      ],
    });
    const brep = res.outputs.at(-1).brep;
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${label}: strict B-Rep failed: ${chk.issues.join('; ')}`);
    const vol = brepMassProperties(brep, 1).volume;
    assert.ok(Math.abs(vol - 8136.66) < 0.1, `${label}: expected full top loop chamfer volume ~8136.66, got ${vol}`);

    const mesh = tessellateBrep(brep);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const x = mesh.positions[i];
      const y = mesh.positions[i + 1];
      const z = mesh.positions[i + 2];
      assert.ok(z >= -1e-4 && z <= 10 + 1e-4, `${label}: z out of bounds: ${z}`);
      assert.ok(x >= -1e-4 && x <= 40 + 1e-4 && y >= -1e-4 && y <= 21 + 1e-4, `${label}: xy fin/flap out of bounds: (${x}, ${y}, ${z})`);
    }
  }
});
