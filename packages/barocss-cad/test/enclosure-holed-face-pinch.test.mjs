import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
} from '../dist/index.js';

const holedPlateFeatures = [
  { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
  { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
  { id: 'h1', kind: 'hole', target: 'plate', face: 'plate.top', center: [32, 16], radius: 4 },
];

const baseHoledPlateVolume = 64 * 32 * 8 - Math.PI * 16 * 8;

function assertStrictSingleSolidCut(features, outputId, label) {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
  const out = res.outputs.find(o => o.id === outputId);
  assert.ok(out, `${label}: expected output ${outputId}`);
  assert.equal(out.brep.bodies.length, 1, `${label}: expected 1 solid body, got ${out.brep.bodies.length}`);
  const chk = checkBrep(out.brep, { strict: true });
  assert.equal(chk.valid, true, `${label}: strict B-Rep failed: ${chk.issues.join('; ')}`);
  const vol = brepMassProperties(out.brep, 1).volume;
  assert.ok(
    vol > 0 && vol < baseHoledPlateVolume,
    `${label}: expected 0 < volume < ${baseHoledPlateVolume.toFixed(1)}, got ${vol.toFixed(1)}`,
  );
}

test('sketch-bounded vent tangent to existing through-hole relieves pinch cleanly (#4196)', () => {
  assertStrictSingleSolidCut(
    [
      ...holedPlateFeatures,
      {
        id: 'vsk',
        kind: 'sketch',
        profile: 'rectangle',
        min: [12, 18],
        max: [52, 30],
        plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      },
      {
        id: 'v',
        kind: 'vent',
        target: 'h1',
        face: 'plate.top',
        sketch: 'vsk',
        pattern: 'linear',
        rimWidth: 2,
        sparWidth: 2,
        slotWidth: 3,
      },
    ],
    'v',
    'vent sketch boundary tangent',
  );
});

test('vent preserves PARAMETER refusal without swallowing non-GEOMETRY errors (#4196)', () => {
  assert.throws(
    () => evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        ...holedPlateFeatures,
        {
          id: 'v',
          kind: 'vent',
          target: 'h1',
          face: 'plate.top',
          boundary: 'rectangle',
          center: [29.5, 24],
          width: 8,
          height: 8,
          pattern: 'linear',
          rimWidth: 5,
          sparWidth: 2,
          slotWidth: 3,
        },
      ],
    }),
    (err) => err?.details?.category === 'PARAMETER',
    'expected PARAMETER refusal when rimWidth consumes the entire vent boundary',
  );
});

test('subtractive enclosure cutouts tangent to existing through-hole produce strict single solids (#4196)', () => {
  const cases = [
    [
      'living-hinge staggered',
      'lh',
      {
        id: 'lh',
        kind: 'living-hinge',
        target: 'h1',
        face: 'plate.top',
        pattern: 'staggered',
        center: [32, 22],
        hingeLength: 24,
        hingeWidth: 6,
        slitWidth: 2,
        slitPitch: 4,
        bridgeWidth: 2,
      },
    ],
    [
      'living-hinge lattice',
      'lh',
      {
        id: 'lh',
        kind: 'living-hinge',
        target: 'h1',
        face: 'plate.top',
        pattern: 'lattice',
        center: [32, 22],
        hingeLength: 24,
        hingeWidth: 6,
        slitWidth: 2,
        slitPitch: 4,
        bridgeWidth: 2,
      },
    ],
    [
      'snap-groove window',
      'sg',
      {
        id: 'sg',
        kind: 'snap-groove',
        target: 'h1',
        face: 'plate.top',
        style: 'window',
        center: [32, 24],
        width: 12,
        height: 8,
      },
    ],
    [
      'snap-groove pocket',
      'sg',
      {
        id: 'sg',
        kind: 'snap-groove',
        target: 'h1',
        face: 'plate.top',
        style: 'pocket',
        center: [32, 24],
        width: 12,
        height: 8,
        depth: 3,
      },
    ],
    [
      'keyhole-slot through',
      'kh',
      {
        id: 'kh',
        kind: 'keyhole-slot',
        target: 'h1',
        face: 'plate.top',
        style: 'through',
        center: [32, 24],
        headDiameter: 8,
        neckWidth: 4,
        slotLength: 10,
      },
    ],
    [
      'captive-nut-slot top',
      'cn',
      {
        id: 'cn',
        kind: 'captive-nut-slot',
        target: 'h1',
        face: 'plate.top',
        entry: 'top',
        center: [32, 23],
        acrossFlats: 6,
        nutDepth: 3,
        boltDiameter: 0,
      },
    ],
    [
      'panel-cutout double-d',
      'pc',
      {
        id: 'pc',
        kind: 'panel-cutout',
        target: 'h1',
        face: 'plate.top',
        style: 'double-d',
        center: [32, 24],
        diameter: 8,
        flatSpan: 6.5,
      },
    ],
  ];

  for (const [label, outputId, feature] of cases) {
    assertStrictSingleSolidCut([...holedPlateFeatures, feature], outputId, label);
  }
});
