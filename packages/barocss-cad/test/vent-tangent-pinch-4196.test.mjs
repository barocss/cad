import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
} from '../dist/index.js';

test('vent tangent to existing through-hole relieves 0-mm pinch cleanly (#4196)', () => {
  for (const [label, ventParams] of [
    ['default 38.5x12 0deg', { center: [29.5, 24], width: 38.5, height: 12, angle: 0 }],
    ['rotated 12x12 15deg', { center: [29.5, 24], width: 12, height: 12, angle: 15 }],
  ]) {
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
        { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
        { id: 'h', kind: 'hole', target: 'plate', face: 'plate.top', center: [32, 16], radius: 4 },
        {
          id: 'v',
          kind: 'vent',
          target: 'h',
          face: 'plate.top',
          boundary: 'rectangle',
          ...ventParams,
          pattern: 'linear',
          rimWidth: 2,
          sparWidth: 2,
          slotWidth: 3,
        },
      ],
    });
    const out = res.outputs.find(o => o.id === 'v');
    assert.ok(out, `${label}: expected vent output`);
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `${label}: strict check failed: ${chk.issues.join('; ')}`);
    const vol = brepMassProperties(out.brep, 1).volume;
    const baseVol = 64 * 32 * 8 - Math.PI * 16 * 8;
    assert.ok(vol > 0 && vol < baseVol, `${label}: expected volume < ${baseVol.toFixed(1)}, got ${vol.toFixed(1)}`);
  }
});

test('selective per-opening relief merges crossing slots cleanly without thin foil collars (#4196)', () => {
  const buildAt = (centerY) => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
      { id: 'h', kind: 'hole', target: 'plate', face: 'plate.top', center: [32, 16], radius: 4 },
      {
        id: 'v',
        kind: 'vent',
        target: 'h',
        face: 'plate.top',
        boundary: 'rectangle',
        center: [29.5, centerY],
        width: 38.5,
        height: 17,
        angle: 0,
        pattern: 'linear',
        rimWidth: 2,
        sparWidth: 2,
        slotWidth: 3,
      },
    ],
  }).outputs[0].brep;

  // At centerY=16.5, slot k=0 crosses right through Hole d=8 while slot k=1 touches y=20.0 tangentially.
  const tangentBrep = buildAt(16.5);
  const nudgedBrep = buildAt(16.52);
  assert.equal(checkBrep(tangentBrep, { strict: true }).valid, true);
  assert.equal(checkBrep(nudgedBrep, { strict: true }).valid, true);

  // Global 0.05 mm erosion previously left ~4.1 mm^3 of 0.05 mm foil walls inside the crossed hole;
  // selective per-opening relief keeps volume continuous within < 0.5 mm^3 of the nudged cut.
  const volTangent = brepMassProperties(tangentBrep, 1).volume;
  const volNudged = brepMassProperties(nudgedBrep, 1).volume;
  assert.ok(
    Math.abs(volTangent - volNudged) < 0.5,
    `expected crossing slot to merge without foil collar (got ${volTangent.toFixed(2)} vs ${volNudged.toFixed(2)})`,
  );
});

test('multi-hole tangent + 0.05/0.10 mm secondary hole alignments and non-Z side walls stay strict manifold (#4196)', () => {
  // 1. Two holes with a 0.10 mm bridge inside a crossed slot + a third hole tangent to an adjacent slot.
  const resGap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
      { id: 'h1', kind: 'hole', target: 'plate', face: 'plate.top', center: [20, 16], radius: 4 },
      { id: 'h2', kind: 'hole', target: 'h1', face: 'plate.top', center: [35, 24], radius: 2 },
      { id: 'h3', kind: 'hole', target: 'h2', face: 'plate.top', center: [39.1, 24], radius: 2 },
      {
        id: 'v',
        kind: 'vent',
        target: 'h3',
        face: 'plate.top',
        boundary: 'rectangle',
        center: [29.5, 24],
        width: 38.5,
        height: 12,
        angle: 0,
        pattern: 'linear',
        rimWidth: 2,
        sparWidth: 2,
        slotWidth: 3,
      },
    ],
  });
  assert.equal(checkBrep(resGap.outputs[0].brep, { strict: true }).valid, true);

  // 2. Hole positioned 0.05 mm inside a crossed slot's top edge alongside a 0-mm tangent hole.
  const resOffset = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
      { id: 'h1', kind: 'hole', target: 'plate', face: 'plate.top', center: [20, 16], radius: 4 },
      { id: 'h2', kind: 'hole', target: 'h1', face: 'plate.top', center: [38, 23.45], radius: 2 },
      {
        id: 'v',
        kind: 'vent',
        target: 'h2',
        face: 'plate.top',
        boundary: 'rectangle',
        center: [29.5, 24],
        width: 38.5,
        height: 12,
        angle: 0,
        pattern: 'linear',
        rimWidth: 2,
        sparWidth: 2,
        slotWidth: 3,
      },
    ],
  });
  assert.equal(checkBrep(resOffset.outputs[0].brep, { strict: true }).valid, true);

  // 3. Non-Z side-wall general B-rep path with horizontal through-hole.
  const resSide = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 8] },
      { id: 'wall', kind: 'extrude', sketch: 'sk', height: 32 },
      { id: 'h', kind: 'hole', target: 'wall', face: 'wall.side0', center: [32, 16], radius: 4 },
      {
        id: 'v',
        kind: 'vent',
        target: 'h',
        face: 'wall.side0',
        boundary: 'rectangle',
        center: [29.5, 24],
        width: 38.5,
        height: 12,
        angle: 0,
        pattern: 'linear',
        rimWidth: 2,
        sparWidth: 2,
        slotWidth: 3,
      },
    ],
  });
  assert.equal(checkBrep(resSide.outputs[0].brep, { strict: true }).valid, true);
});

test('vent placed entirely inside an existing through-hole or outside the host face refuses with GEOMETRY (#4196)', () => {
  for (const [label, center, depth] of [
    ['inside hole auto-depth', [32, 16], undefined],
    ['inside hole explicit depth', [32, 16], 4],
    ['outside face explicit depth', [90, 60], 4],
  ]) {
    assert.throws(
      () => evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [
          { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
          { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
          { id: 'h', kind: 'hole', target: 'plate', face: 'plate.top', center: [32, 16], radius: 10 },
          {
            id: 'v',
            kind: 'vent',
            target: 'h',
            face: 'plate.top',
            boundary: 'rectangle',
            center,
            width: 12,
            height: 12,
            rimWidth: 2,
            sparWidth: 2,
            slotWidth: 3,
            pattern: 'linear',
            ...(depth !== undefined ? { depth } : {}),
          },
        ],
      }),
      (err) => err instanceof BarocssError && err.code === 'GEOMETRY' && /solid material/i.test(err.message),
      `${label}: expected coded GEOMETRY refusal`,
    );
  }
});
