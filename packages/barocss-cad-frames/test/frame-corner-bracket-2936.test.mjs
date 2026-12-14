import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, tessellateBrep } from '@barocss/cad';
import { buildFrameCornerBracket } from '../src/frame-corner-bracket.ts';
import { buildFrameBasePlate } from '../src/frame-base-plate.ts';
import { buildFrameClampSolid } from '../src/frame-clamp.ts';
import { buildFrameLugSolids } from '../src/frame-lug.ts';
import { buildFrameSplicePlate, computeFrameSpliceBoltCenters } from '../src/frame-splice.ts';
import { registerCadFramesOperations } from '../src/registry.ts';

registerCadFramesOperations();

function partDoc(features) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

function brepBounds(brep) {
  const mesh = tessellateBrep(brep);
  assert.ok(mesh.positions.length > 0 && mesh.indices.length > 0, 'expected non-empty tessellation');
  let xMin = Infinity, xMax = -Infinity;
  let yMin = Infinity, yMax = -Infinity;
  let zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
    if (x < xMin) xMin = x; if (x > xMax) xMax = x;
    if (y < yMin) yMin = y; if (y > yMax) yMax = y;
    if (z < zMin) zMin = z; if (z > zMax) zMax = z;
  }
  return { xMin, xMax, yMin, yMax, zMin, zMax };
}

test('frame-corner-bracket builds twin-side gusseted 4040 corner bracket with slotted bores (#2936)', () => {
  const res = evaluateCadPart(partDoc([{
    id: 'cb1',
    kind: 'frame-corner-bracket',
    gussetStyle: 'twin-side',
    legLength: 40,
    legHeight: 40,
    width: 36,
    wallThickness: 6,
    gussetThickness: 5,
    boltDiameter: 8.5,
    slotLength: 6,
    holesPerLeg: 1,
  }]));
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for twin-side corner bracket');
  const checked = checkBrep(brep, { strict: true });
  assert.equal(checked.valid, true, checked.issues.join('; '));
  const b = brepBounds(brep);
  assert.ok(Math.abs(b.xMin) < 0.08 && Math.abs(b.xMax - 40) < 0.08, `expected X=[0,40], got [${b.xMin},${b.xMax}]`);
  assert.ok(Math.abs(b.yMin - (-18)) < 0.08 && Math.abs(b.yMax - 18) < 0.08, `expected Y=[-18,18], got [${b.yMin},${b.yMax}]`);
  assert.ok(Math.abs(b.zMin) < 0.08 && Math.abs(b.zMax - 40) < 0.08, `expected Z=[0,40], got [${b.zMin},${b.zMax}]`);
});

test('frame-corner-bracket supports center-rib 4-bolt and ungusseted 2-holes-per-leg variants (#2936)', () => {
  const centerRes = evaluateCadPart(partDoc([{
    id: 'cb_center',
    kind: 'frame-corner-bracket',
    gussetStyle: 'center',
    legLength: 48,
    legHeight: 48,
    width: 44,
    wallThickness: 6,
    gussetThickness: 6,
    boltDiameter: 6.6,
    slotLength: 0,
    holesPerLeg: 1,
    rotation: 90,
  }]));
  const centerBrep = centerRes.outputs[0]?.brep;
  assert.ok(centerBrep);
  assert.equal(checkBrep(centerBrep, { strict: true }).valid, true);

  const plainRes = evaluateCadPart(partDoc([{
    id: 'cb_plain',
    kind: 'frame-corner-bracket',
    gussetStyle: 'none',
    legLength: 64,
    legHeight: 64,
    width: 30,
    wallThickness: 6,
    boltDiameter: 8.5,
    slotLength: 0,
    holesPerLeg: 2,
  }]));
  const plainBrep = plainRes.outputs[0]?.brep;
  assert.ok(plainBrep);
  assert.equal(checkBrep(plainBrep, { strict: true }).valid, true);
});

test('frame-corner-bracket refuses oversized gussetThickness or boltDiameter cleanly (#2936)', () => {
  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'cb_bad1',
    kind: 'frame-corner-bracket',
    gussetStyle: 'twin-side',
    legLength: 40,
    legHeight: 40,
    width: 20,
    wallThickness: 6,
    gussetThickness: 9,
  }])), /gussetThickness/);

  assert.throws(() => evaluateCadPart(partDoc([{
    id: 'cb_bad2',
    kind: 'frame-corner-bracket',
    gussetStyle: 'twin-side',
    legLength: 40,
    legHeight: 40,
    width: 24,
    wallThickness: 6,
    gussetThickness: 5,
    boltDiameter: 14,
  }])), /boltDiameter/);
});

test('#3922: buildFrameCornerBracket rejects NaN, Infinity, -Infinity, and invalid domain values across all 7 numeric params + enum/count guards', () => {
  const fail = (code, msg) => {
    const err = new Error(`${code}: ${msg}`);
    err.code = code;
    throw err;
  };
  const validSpec = {
    gussetStyle: 'twin-side',
    legLength: 40,
    legHeight: 40,
    width: 36,
    wallThickness: 6,
    gussetThickness: 5,
    boltDiameter: 8,
    slotLength: 6,
    holesPerLeg: 1,
  };

  // Every numeric field must fail with PARAMETER on NaN, +Infinity, and -Infinity
  const numericFields = [
    'legLength',
    'legHeight',
    'width',
    'wallThickness',
    'gussetThickness',
    'boltDiameter',
    'slotLength',
  ];
  for (const field of numericFields) {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.throws(
        () => buildFrameCornerBracket({ ...validSpec, [field]: bad }, 'cb', fail),
        (err) => err.code === 'PARAMETER' && err.message.includes(field),
        `expected PARAMETER failure for ${field}=${String(bad)}`,
      );
    }
  }

  // Exact reproduction cases from #3922:
  // 1) boltDiameter: NaN must NOT silently produce a 0-hole solid
  assert.throws(
    () => buildFrameCornerBracket({ ...validSpec, boltDiameter: Number.NaN }, 'cb1', fail),
    (err) => err.code === 'PARAMETER' && /boltDiameter/.test(err.message),
  );
  // 2) slotLength: NaN with holesPerLeg: 1 and holesPerLeg: 2 must NOT fall back to circular or emit NaN coords
  for (const holesPerLeg of [1, 2]) {
    assert.throws(
      () => buildFrameCornerBracket({
        ...validSpec,
        gussetStyle: 'none',
        legLength: 64,
        legHeight: 64,
        slotLength: Number.NaN,
        holesPerLeg,
      }, 'cb2', fail),
      (err) => err.code === 'PARAMETER' && /slotLength/.test(err.message),
    );
  }
  // 3) All-Infinity wallThickness/legLength/legHeight bypass must be rejected upfront
  assert.throws(
    () => buildFrameCornerBracket({
      ...validSpec,
      gussetStyle: 'none',
      legLength: Number.POSITIVE_INFINITY,
      legHeight: Number.POSITIVE_INFINITY,
      width: Number.POSITIVE_INFINITY,
      wallThickness: Number.POSITIVE_INFINITY,
      boltDiameter: 0,
      slotLength: 0,
    }, 'cb3', fail),
    (err) => err.code === 'PARAMETER',
  );
  // 4) Negative boltDiameter / slotLength, non-finite gussetThickness even when gussetStyle='none', invalid holesPerLeg & gussetStyle
  assert.throws(
    () => buildFrameCornerBracket({ ...validSpec, boltDiameter: -1 }, 'cb4', fail),
    (err) => err.code === 'PARAMETER' && /boltDiameter/.test(err.message),
  );
  assert.throws(
    () => buildFrameCornerBracket({ ...validSpec, slotLength: -0.5 }, 'cb5', fail),
    (err) => err.code === 'PARAMETER' && /slotLength/.test(err.message),
  );
  assert.throws(
    () => buildFrameCornerBracket({ ...validSpec, gussetStyle: 'none', gussetThickness: Number.NaN }, 'cb6', fail),
    (err) => err.code === 'PARAMETER' && /gussetThickness/.test(err.message),
  );
  for (const badHoles of [0, 3, 1.5, Number.NaN]) {
    assert.throws(
      () => buildFrameCornerBracket({ ...validSpec, holesPerLeg: badHoles }, 'cb7', fail),
      (err) => err.code === 'PARAMETER' && /holesPerLeg/.test(err.message),
    );
  }
  assert.throws(
    () => buildFrameCornerBracket({ ...validSpec, gussetStyle: 'invalid' }, 'cb8', fail),
    (err) => err.code === 'PARAMETER' && /gussetStyle/.test(err.message),
  );

  // Valid edge cases still build strict watertight B-Reps: gussetStyle='none' with gussetThickness=0 & boltDiameter=0, and 2 slotted holes/leg
  const plainZero = buildFrameCornerBracket({
    gussetStyle: 'none',
    legLength: 40,
    legHeight: 40,
    width: 30,
    wallThickness: 6,
    gussetThickness: 0,
    boltDiameter: 0,
    slotLength: 0,
    holesPerLeg: 1,
  }, 'cb_ok_plain', fail);
  assert.equal(checkBrep(plainZero, { strict: true }).valid, true);

  const twoSlotted = buildFrameCornerBracket({
    gussetStyle: 'none',
    legLength: 72,
    legHeight: 72,
    width: 32,
    wallThickness: 6,
    gussetThickness: 0,
    boltDiameter: 8,
    slotLength: 6,
    holesPerLeg: 2,
  }, 'cb_ok_2slot', fail);
  assert.equal(checkBrep(twoSlotted, { strict: true }).valid, true);
});

test('#3922 sibling audit: frame-base-plate, frame-clamp, frame-lug, and frame-splice reject NaN/Infinity inputs with PARAMETER', () => {
  const fail = (code, msg) => {
    const err = new Error(`${code}: ${msg}`);
    err.code = code;
    throw err;
  };
  const dummyFrame = {
    origin: [0, 0, 0],
    u: [1, 0, 0],
    v: [0, 1, 0],
    n: [0, 0, 1],
    vSign: 1,
  };

  // frame-base-plate
  const basePlate = {
    center: [0, 0],
    width: 60,
    length: 60,
    thickness: 8,
    cornerRadius: 4,
    boltPattern: '4-bolt',
    boltHoleDiameter: 8,
    boltMargin: 10,
    angleDeg: 0,
    embed: 0,
  };
  for (const patch of [
    { cornerRadius: Number.NaN },
    { width: Number.POSITIVE_INFINITY },
    { thickness: Number.POSITIVE_INFINITY },
    { boltHoleDiameter: Number.POSITIVE_INFINITY },
    { boltMargin: Number.POSITIVE_INFINITY },
    { embed: Number.NaN },
    { center: [Number.NaN, 0] },
  ]) {
    assert.throws(
      () => buildFrameBasePlate(dummyFrame, { ...basePlate, ...patch }, 'bp', fail),
      (err) => err.code === 'PARAMETER',
    );
  }

  // frame-clamp
  const clamp = {
    center: [0, 0],
    style: 'u-strap',
    tubeDiameter: 25,
    bandWidth: 20,
    thickness: 3,
    earLength: 16,
    boltHoleDiameter: 6,
    standoff: 0,
    angleDeg: 0,
    embed: 0,
  };
  for (const patch of [
    { tubeDiameter: Number.POSITIVE_INFINITY },
    { bandWidth: Number.POSITIVE_INFINITY },
    { boltHoleDiameter: Number.NaN },
    { standoff: Number.POSITIVE_INFINITY },
    { embed: Number.NaN },
    { style: 'bogus' },
  ]) {
    assert.throws(
      () => buildFrameClampSolid(dummyFrame, { ...clamp, ...patch }, 'cl', fail),
      (err) => err.code === 'PARAMETER',
    );
  }

  // frame-lug
  const lug = {
    center: [0, 0],
    style: 'clevis',
    width: 30,
    height: 30,
    thickness: 8,
    holeDiameter: 10,
    clevisGap: 14,
    angleDeg: 0,
    embed: 0,
  };
  for (const patch of [
    { width: Number.POSITIVE_INFINITY },
    { height: Number.POSITIVE_INFINITY },
    { clevisGap: Number.POSITIVE_INFINITY },
    { embed: Number.NaN },
    { style: 'bogus' },
  ]) {
    assert.throws(
      () => buildFrameLugSolids(dummyFrame, { ...lug, ...patch }, 'lg', fail),
      (err) => err.code === 'PARAMETER',
    );
  }

  // frame-splice
  const splice = {
    center: [0, 0],
    length: 120,
    width: 40,
    thickness: 6,
    chamfer: 4,
    boltDiameter: 8,
    boltsPerSide: 2,
    boltRows: 2,
    seamSpan: 30,
    boltPitch: 25,
    rowGauge: 20,
    angleDeg: 0,
    embed: 0,
  };
  for (const patch of [
    { length: Number.POSITIVE_INFINITY },
    { width: Number.POSITIVE_INFINITY },
    { chamfer: Number.NaN },
    { boltDiameter: Number.POSITIVE_INFINITY },
    { seamSpan: Number.POSITIVE_INFINITY },
    { boltPitch: Number.POSITIVE_INFINITY },
    { rowGauge: Number.POSITIVE_INFINITY },
  ]) {
    assert.throws(
      () => computeFrameSpliceBoltCenters({ ...splice, ...patch }, fail),
      (err) => err.code === 'PARAMETER',
    );
  }
  for (const patch of [{ thickness: Number.POSITIVE_INFINITY }, { embed: Number.NaN }, { center: [0, Number.POSITIVE_INFINITY] }]) {
    assert.throws(
      () => buildFrameSplicePlate(dummyFrame, { ...splice, ...patch }, 'sp', fail),
      (err) => err.code === 'PARAMETER',
    );
  }
});
