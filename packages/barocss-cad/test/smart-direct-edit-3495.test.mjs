import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  booleanAnalytic,
  analyticOfFace,
  brepMassProperties,
  detectSmartDirectEditGroups,
  expandSmartDirectEditSelection,
  applySmartMultiFaceDirectEdit,
  oneClickDeleteAndPatch,
} from '../dist/index.js';

const D = (features, parameters = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });
const rectSketch = (id, x0, y0, x1, y1) => ({ id, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] });
const circleSketch = (id, cx, cy, r) => ({ id, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r });
const extrude = (id, sketch, height, extra = {}) => ({ id, kind: 'extrude', sketch, height, ...extra });

const makeBox = (id, x0, y0, x1, y1, height, from = 0) => evaluateCadPart(D([
  rectSketch(`${id}_sk`, x0, y0, x1, y1),
  extrude(id, `${id}_sk`, height, from === 0 ? {} : { from }),
])).outputs[0].brep;

const makeCylinder = (id, cx, cy, r, height, from = 0) => evaluateCadPart(D([
  circleSketch(`${id}_sk`, cx, cy, r),
  extrude(id, `${id}_sk`, height, from === 0 ? {} : { from }),
])).outputs[0].brep;

test('#3495: detectSmartDirectEditGroups + applySmartMultiFaceDirectEdit resizes all same-radius holes at once', () => {
  const plate = makeBox('plate', 0, 0, 40, 20, 10);
  const h1 = makeCylinder('h1', 10, 10, 3, 14, -2);
  const h2 = makeCylinder('h2', 30, 10, 3, 14, -2);
  const withH1 = booleanAnalytic(plate, h1, 'difference', 'cut_h1');
  const plateWithTwoHoles = booleanAnalytic(withH1, h2, 'difference', 'cut_h2');

  const holeFaces = plateWithTwoHoles.faces.filter(f => {
    const a = analyticOfFace(f);
    return a && a.kind === 'cylinder' && a.outward === -1;
  });
  assert.ok(holeFaces.length >= 2, `expected >= 2 bore cylinder faces, got ${holeFaces.length}`);

  // Pick only ONE cylindrical face of the first hole
  const seedFace = holeFaces[0].name ?? holeFaces[0].id;
  const detected = detectSmartDirectEditGroups(plateWithTwoHoles, [seedFace]);

  assert.ok(detected.byKind['same-radius-holes'], 'expected same-radius-holes group');
  assert.equal(detected.byKind['same-radius-holes'].faceIds.length, holeFaces.length);
  assert.ok(Math.abs(detected.byKind['same-radius-holes'].radiusMM - 3) < 1e-3);
  assert.ok(detected.byKind['symmetric'], 'expected symmetric counterpart hole across midplane-x');

  const expanded = expandSmartDirectEditSelection(plateWithTwoHoles, [seedFace], ['same-radius-holes']);
  assert.equal(expanded.faceIds.length, holeFaces.length);

  // Resize ALL matching holes from R=3 to R=4 in a single smart direct edit call
  const resized = applySmartMultiFaceDirectEdit(plateWithTwoHoles, {
    seedFaces: [seedFace],
    enabledGroups: ['same-radius-holes'],
    action: { kind: 'resize-radius', newRadiusMM: 4 },
  });

  assert.equal(resized.check.valid, true);
  assert.equal(resized.stepCount, 2);
  const resizedBores = resized.brep.faces.filter(f => {
    const a = analyticOfFace(f);
    return a && a.kind === 'cylinder' && a.outward === -1;
  });
  assert.ok(resizedBores.length >= 2);
  for (const bore of resizedBores) {
    const a = analyticOfFace(bore);
    assert.ok(a && a.kind === 'cylinder' && Math.abs(a.radius - 4) < 1e-2, `expected radius ~4, got ${a?.kind === 'cylinder' ? a.radius : 'none'}`);
  }
});

test('#3495: symmetric wall auto-detection + multi-face offset & co-planar face detection', () => {
  // 1. Symmetric box wall offset (20 x 10 x 6 -> offset +X and symmetric -X by +2 mm -> 24 x 10 x 6)
  const box = makeBox('b', 0, 0, 20, 10, 6);

  const plusXFace = box.faces.find(f => {
    const a = analyticOfFace(f);
    return a && a.kind === 'plane' && a.normal[0] > 0.99;
  });
  assert.ok(plusXFace, 'expected +X planar face');

  const detected = detectSmartDirectEditGroups(box, [plusXFace.name ?? plusXFace.id]);
  assert.ok(detected.byKind['symmetric'], 'expected symmetric -X face detection');
  assert.equal(detected.byKind['symmetric'].faceIds.length, 2);

  const edited = applySmartMultiFaceDirectEdit(box, {
    seedFaces: [plusXFace.name ?? plusXFace.id],
    enabledGroups: ['symmetric'],
    action: { kind: 'offset', distanceMM: 2 },
  });
  assert.equal(edited.check.valid, true);
  const volAfter = brepMassProperties(edited.brep, 1).volume;
  assert.ok(Math.abs(volAfter - 24 * 10 * 6) < 1e-2, `expected symmetric volume 1440, got ${volAfter}`);

  // 2. Co-planar face detection on a U-channel (two separate co-planar top rails at z=10)
  const baseBlock = makeBox('u_base', 0, 0, 30, 10, 10);
  const slotTool = makeBox('slot_cut', 10, -1, 20, 11, 6, 6);
  const uChannel = booleanAnalytic(baseBlock, slotTool, 'difference', 'u_channel');

  const topRailFaces = uChannel.faces.filter(f => {
    const a = analyticOfFace(f);
    return a && a.kind === 'plane' && a.normal[2] > 0.99 && Math.abs(a.origin[2] - 10) < 1e-3;
  });
  assert.equal(topRailFaces.length, 2, 'expected 2 co-planar top rail faces on U-channel');

  const coplanarDetected = detectSmartDirectEditGroups(uChannel, [topRailFaces[0].name ?? topRailFaces[0].id]);
  assert.ok(coplanarDetected.byKind['co-planar'], 'expected co-planar group detection');
  assert.equal(coplanarDetected.byKind['co-planar'].faceIds.length, 2);
});

test('#3495: 1-Click Delete & Patch removes a through-hole from a single selected face and restores solid volume', () => {
  const plate = makeBox('p', 0, 0, 40, 20, 10);
  const holeCyl = makeCylinder('hole', 20, 10, 4, 14, -2);
  const plateWithHole = booleanAnalytic(plate, holeCyl, 'difference', 'plate_hole');

  const boreFace = plateWithHole.faces.find(f => {
    const a = analyticOfFace(f);
    return a && a.kind === 'cylinder' && a.outward === -1;
  });
  assert.ok(boreFace, 'expected cylindrical bore face');

  // 1-click delete selecting only a single face of the hole
  const patched = oneClickDeleteAndPatch(plateWithHole, [boreFace.name ?? boreFace.id]);
  assert.equal(patched.check.valid, true);
  assert.equal(patched.featureKind, 'through-hole');
  assert.ok(patched.resolvedFaceIds.length >= 1);

  const volAfter = brepMassProperties(patched.brep, 1).volume;
  assert.ok(Math.abs(volAfter - 40 * 20 * 10) < 1e-1, `expected healed plate volume ~8000, got ${volAfter}`);
});
