import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, emptyCadPart, evaluateCadPart } from '@barocss/cad';
import { flatPatternOf, registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

function brepZBounds(brep) {
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const v of brep.vertices) {
    if (v.point[2] < minZ) minZ = v.point[2];
    if (v.point[2] > maxZ) maxZ = v.point[2];
  }
  return { minZ, maxZ };
}

function basePlateFeatures() {
  return [
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [80, 50],
    },
    {
      id: 'plate',
      kind: 'sheet-base',
      sketch: 'sk',
      thickness: 2,
      bendRadius: 2,
      kFactor: 0.5,
    },
  ];
}

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs[0];
}

function pickTopRightEdge() {
  const base = evalPart(basePlateFeatures());
  const e = base.brep.edges.find(ed => {
    const pts = ed.curve.controlPoints;
    return pts.length === 2
      && Math.abs(pts[0][2] - 2) < 1e-6 && Math.abs(pts[1][2] - 2) < 1e-6
      && Math.abs(pts[0][0] - 80) < 1e-6 && Math.abs(pts[1][0] - 80) < 1e-6;
  });
  assert.ok(e?.name, 'expected straight top edge at x=80, z=2');
  return e.name;
}

test('sheet-flange flip=true bends downward with opposite flat-pattern direction and strict B-rep (#2346)', () => {
  const edge = pickTopRightEdge();
  const up = evalPart([
    ...basePlateFeatures(),
    { id: 'fl', kind: 'sheet-flange', target: 'plate', edge, length: 20, angle: 90, flip: false },
  ]);
  const down = evalPart([
    ...basePlateFeatures(),
    { id: 'fl', kind: 'sheet-flange', target: 'plate', edge, length: 20, angle: 90, flip: true },
  ]);

  assert.equal(checkBrep(down.brep, { strict: true }).valid, true);
  const upZ = brepZBounds(up.brep);
  const downZ = brepZBounds(down.brep);
  assert.ok(upZ.maxZ > 15 && Math.abs(upZ.minZ) < 1e-5, `expected up flange in [0, 20], got [${upZ.minZ}, ${upZ.maxZ}]`);
  assert.ok(downZ.minZ < -15 && Math.abs(downZ.maxZ - 2) < 1e-5, `expected down flange in [-18, 2], got [${downZ.minZ}, ${downZ.maxZ}]`);

  const fpUp = flatPatternOf(up);
  const fpDown = flatPatternOf(down);
  assert.equal(fpUp.bends.length, 1);
  assert.equal(fpDown.bends.length, 1);
  assert.notEqual(fpUp.bends[0].direction, fpDown.bends[0].direction);
  assert.ok(Math.abs((fpUp.box.max[0] - fpUp.box.min[0]) - (fpDown.box.max[0] - fpDown.box.min[0])) < 1e-4);
  assert.ok(Math.abs((fpUp.box.max[1] - fpUp.box.min[1]) - (fpDown.box.max[1] - fpDown.box.min[1])) < 1e-4);

  // Partial-width flipped flange with rectangular relief
  const partialDown = evalPart([
    ...basePlateFeatures(),
    {
      id: 'fl',
      kind: 'sheet-flange',
      target: 'plate',
      edge,
      length: 18,
      angle: 90,
      offsets: [10, 10],
      relief: { kind: 'rectangular', width: 2, depth: 3 },
      flip: true,
    },
  ]);
  assert.equal(checkBrep(partialDown.brep, { strict: true }).valid, true);
  assert.ok(brepZBounds(partialDown.brep).minZ < -14);
});

test('sheet-hem flip=true folds downward across all 4 hem modes with opposite flat-pattern direction (#2346)', () => {
  const edge = pickTopRightEdge();
  const cases = [
    { hemType: 'open', length: 8, gap: 2 },
    { hemType: 'closed', length: 8 },
    { hemType: 'teardrop', length: 2, radius: 2, angle: 220 },
    { hemType: 'rolled', radius: 2.5, angle: 250 },
  ];
  for (const cfg of cases) {
    const up = evalPart([...basePlateFeatures(), { id: 'hm', kind: 'sheet-hem', target: 'plate', edge, ...cfg }]);
    const down = evalPart([...basePlateFeatures(), { id: 'hm', kind: 'sheet-hem', target: 'plate', edge, ...cfg, flip: true }]);
    assert.equal(checkBrep(down.brep, { strict: true }).valid, true, `${cfg.hemType} flipped hem B-rep invalid`);
    assert.ok(brepZBounds(down.brep).minZ < -1, `expected ${cfg.hemType} flipped hem below z=0`);
    const fpUp = flatPatternOf(up);
    const fpDown = flatPatternOf(down);
    assert.equal(fpUp.bends.length, 1);
    assert.equal(fpDown.bends.length, 1);
    assert.notEqual(fpUp.bends[0].direction, fpDown.bends[0].direction, `${cfg.hemType} bend direction must flip`);
  }
});

test('sheet-jog flip=true steps downward and unfolds both bends with opposite directions (#2346)', () => {
  const edge = pickTopRightEdge();
  for (const angle of [90, 45]) {
    const up = evalPart([...basePlateFeatures(), { id: 'jg', kind: 'sheet-jog', target: 'plate', edge, offset: 12, length: 15, angle }]);
    const down = evalPart([...basePlateFeatures(), { id: 'jg', kind: 'sheet-jog', target: 'plate', edge, offset: 12, length: 15, angle, flip: true }]);
    assert.equal(checkBrep(down.brep, { strict: true }).valid, true, `${angle}° flipped jog B-rep invalid`);
    const downZ = brepZBounds(down.brep);
    assert.ok(Math.abs(downZ.minZ - -12) < 1e-5, `expected minZ=-12 for ${angle}° flipped jog, got ${downZ.minZ}`);
    assert.ok(Math.abs(downZ.maxZ - 2) < 1e-5, `expected maxZ=2 for ${angle}° flipped jog, got ${downZ.maxZ}`);

    const fpUp = flatPatternOf(up);
    const fpDown = flatPatternOf(down);
    assert.equal(fpUp.bends.length, 2);
    assert.equal(fpDown.bends.length, 2);
    assert.notEqual(fpUp.bends[0].direction, fpDown.bends[0].direction);
    assert.notEqual(fpUp.bends[1].direction, fpDown.bends[1].direction);
    assert.ok(Math.abs((fpUp.box.max[0] - fpUp.box.min[0]) - (fpDown.box.max[0] - fpDown.box.min[0])) < 1e-4);
  }
});
