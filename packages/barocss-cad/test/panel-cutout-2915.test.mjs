import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, brepMassProperties, tessellateBrep } from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: features.map((f, i) => ({ id: `f${i + 1}`, ...f })),
  });
}

test('panel-cutout cuts Double-D, D-flat & keyed anti-rotation cutouts with twin mounting ears (#2915)', () => {
  const base = evalPart([
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 36] },
    { kind: 'extrude', sketch: 'f1', height: 6 },
  ]);
  const plateVol = brepMassProperties(base.outputs[0].brep, 1).volume;

  const dd = evalPart([
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 36] },
    { kind: 'extrude', sketch: 'f1', height: 6 },
    {
      kind: 'panel-cutout',
      target: 'f2',
      face: 'f2.top',
      center: [32, 18],
      style: 'double-d',
      diameter: 16,
      flatSpan: 13.5,
      mountHoleDiameter: 3.2,
      mountHoleSpacing: 26,
      angle: 0,
    },
  ]);
  const ddBrep = dd.outputs[0]?.brep;
  assert.ok(ddBrep, 'expected exact B-Rep for double-d panel cutout');
  const ddCheck = checkBrep(ddBrep, { strict: true });
  assert.equal(ddCheck.valid, true, ddCheck.issues.join('; '));
  assert.ok(tessellateBrep(ddBrep).indices.length > 0);
  const ddVol = brepMassProperties(ddBrep, 1).volume;
  assert.ok(ddVol < plateVol - 800 && ddVol > plateVol - 2200, `unexpected double-d volume ${ddVol}`);

  const df = evalPart([
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 36] },
    { kind: 'extrude', sketch: 'f1', height: 6 },
    {
      kind: 'panel-cutout',
      target: 'f2',
      face: 'f2.top',
      center: [32, 18],
      style: 'd-flat',
      diameter: 16,
      flatSpan: 14.2,
      angle: 30,
    },
  ]);
  const dfBrep = df.outputs[0]?.brep;
  assert.ok(dfBrep, 'expected exact B-Rep for d-flat panel cutout');
  const dfCheck = checkBrep(dfBrep, { strict: true });
  assert.equal(dfCheck.valid, true, dfCheck.issues.join('; '));
  assert.ok(brepMassProperties(dfBrep, 1).volume < plateVol - 800);

  const keyed = evalPart([
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 36] },
    { kind: 'extrude', sketch: 'f1', height: 6 },
    {
      kind: 'panel-cutout',
      target: 'f2',
      face: 'f2.top',
      center: [32, 18],
      style: 'keyed',
      diameter: 16,
      keyWidth: 3.2,
      keyDepth: 1.8,
      depth: 3,
      angle: 90,
    },
  ]);
  const keyBrep = keyed.outputs[0]?.brep;
  assert.ok(keyBrep, 'expected exact B-Rep for keyed blind panel cutout');
  const keyCheck = checkBrep(keyBrep, { strict: true });
  assert.equal(keyCheck.valid, true, keyCheck.issues.join('; '));
  assert.ok(brepMassProperties(keyBrep, 1).volume > ddVol, 'blind keyed pocket removes less volume than through double-d + ears');
});

test('panel-cutout refuses invalid flatSpan or overlapping mounting holes cleanly (#2915)', () => {
  assert.throws(() => evalPart([
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 36] },
    { kind: 'extrude', sketch: 'f1', height: 6 },
    {
      kind: 'panel-cutout',
      target: 'f2',
      face: 'f2.top',
      center: [32, 18],
      style: 'double-d',
      diameter: 16,
      flatSpan: 16,
    },
  ]), /flatSpan/);

  assert.throws(() => evalPart([
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 36] },
    { kind: 'extrude', sketch: 'f1', height: 6 },
    {
      kind: 'panel-cutout',
      target: 'f2',
      face: 'f2.top',
      center: [32, 18],
      style: 'double-d',
      diameter: 16,
      flatSpan: 13.5,
      mountHoleDiameter: 3.2,
      mountHoleSpacing: 16,
    },
  ]), /mountHoleSpacing/);
});

test('panel-cutout auto-through probes perimeter when centered directly over an existing pilot hole (#2928)', () => {
  const res = evalPart([
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
    { kind: 'extrude', sketch: 'f1', height: 8 },
    { kind: 'hole', target: 'f2', face: 'f2.top', center: [32, 16], radius: 4 },
    {
      kind: 'panel-cutout',
      target: 'f3',
      face: 'f2.top',
      center: [32, 16],
      style: 'double-d',
      diameter: 16,
      flatSpan: 13.5,
      mountHoleDiameter: 3.2,
      mountHoleSpacing: 26,
    },
  ]);
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected auto-through panel-cutout over existing pilot hole to succeed');
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
});
