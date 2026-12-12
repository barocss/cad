import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BrepError,
  analyzeStartEndConditions,
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  extrudeWithConditions,
  kernelDiagnosticOf,
  prismaticFromProfile,
  revolveProfile,
  revolveWithConditions,
  transformBrep,
} from '../dist/index.js';

function makeBox(dx, dy, dz, tag = 'box') {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [dx, 0] },
      { kind: 'line', start: [dx, dy] },
      { kind: 'line', start: [0, dy] },
    ],
    from: 0,
    height: dz,
    tag,
  });
  return brepFromPrismatic(prism, { id: tag });
}

function makeHollowCylinder(rOuter, rInner, height, tag = 'pipe') {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'arc', start: [rOuter, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [-rOuter, 0], center: [0, 0], direction: 'ccw' },
    ],
    holes: [[
      { kind: 'arc', start: [rInner, 0], center: [0, 0], direction: 'cw' },
      { kind: 'arc', start: [-rInner, 0], center: [0, 0], direction: 'cw' },
    ]],
    from: 0,
    height,
    tag,
  });
  return brepFromPrismatic(prism, { id: tag });
}

function circleProfile(radius) {
  return [
    { kind: 'arc', start: [radius, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-radius, 0], center: [0, 0], direction: 'ccw' },
  ];
}

function rectProfile(cx, cy, w, h) {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const y0 = cy - h / 2;
  const y1 = cy + h / 2;
  return [
    { kind: 'line', start: [x0, y0] },
    { kind: 'line', start: [x1, y0] },
    { kind: 'line', start: [x1, y1] },
    { kind: 'line', start: [x0, y1] },
  ];
}

// ============================================================================
// 1. Dome-face Extrude / Boss (From-Surface on Sphere + Blind)
// ============================================================================

test('extrudeWithConditions: dome-face boss starts from spherical dome surface and unions cleanly', () => {
  const sphere = revolveProfile({
    id: 'dome',
    profile: [
      { kind: 'line', start: [0, -20] },
      { kind: 'arc', start: [0, 20], center: [0, 0], direction: 'cw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const dome = transformBrep(sphere, {
    matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0],
    offset: [0, 0, 0],
  });
  const domeFace = dome.faces.find(f => f.analytic?.kind === 'sphere');
  assert.ok(domeFace, 'expected spherical dome face');

  const analysis = analyzeStartEndConditions({
    target: dome,
    profile: circleProfile(5),
    frame: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, 1] },
    start: { kind: 'from-surface', face: domeFace.name ?? domeFace.id },
    end: { kind: 'blind', distance: 6 },
    operation: 'add',
  });
  assert.equal(analysis.feasible, true);
  assert.equal(analysis.startSurfaceKind, 'sphere');

  const res = extrudeWithConditions({
    target: dome,
    profile: circleProfile(5),
    frame: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, 1] },
    start: { kind: 'from-surface', face: domeFace.name ?? domeFace.id },
    end: { kind: 'blind', distance: 6 },
    operation: 'add',
    id: 'dome_boss',
  });
  assert.equal(res.checkReport.valid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  const baseVol = brepMassProperties(dome, 1).volume;
  const newVol = brepMassProperties(res.brep, 1).volume;
  assert.ok(newVol > baseVol + 400, `expected boss to add significant volume (${newVol} vs ${baseVol})`);
});

// ============================================================================
// 2. Conformal Rib on Curved Enclosure Lid (From-Surface + Offset-From-Surface)
// ============================================================================

test('extrudeWithConditions: conformal rib on curved cylindrical enclosure lid matches exact constant clearance', () => {
  const cyl = brepFromPrismatic(
    prismaticFromProfile({
      outer: circleProfile(25),
      from: 0,
      height: 40,
      tag: 'lid',
    }),
    { id: 'lid' },
  );
  // Rotate so cylinder axis is along +Y (x=0, z=0, y in [0, 40])
  const lid = transformBrep(cyl, {
    matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0],
    offset: [0, 0, 0],
  });
  const cutBox = transformBrep(makeBox(80, 60, 40, 'half'), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [-40, -10, -40],
  });
  const archLid = booleanAnalytic(lid, cutBox, 'difference', { id: 'arch' });
  const cylFace = archLid.faces.find(f => f.analytic?.kind === 'cylinder');
  assert.ok(cylFace, 'expected cylindrical lid face');

  const resNew = extrudeWithConditions({
    target: archLid,
    profile: rectProfile(0, 20, 12, 20),
    frame: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, 1] },
    start: { kind: 'from-surface', face: cylFace.name ?? cylFace.id },
    end: { kind: 'offset-from-surface', face: cylFace.name ?? cylFace.id, offset: 4 },
    operation: 'new-body',
    id: 'conf_rib_new',
  });
  assert.equal(resNew.checkReport.valid, true);
  assert.equal(resNew.analysis.startSurfaceKind, 'cylinder');
  assert.equal(resNew.analysis.endSurfaceKind, 'cylinder');

  const ribVol = brepMassProperties(resNew.brep, 1).volume;
  assert.ok(ribVol > 950 && ribVol < 1150, `conformal rib volume ${ribVol} mm^3`);

  const resAdd = extrudeWithConditions({
    target: archLid,
    profile: rectProfile(0, 20, 12, 20),
    frame: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, 1] },
    start: { kind: 'from-surface', face: cylFace.name ?? cylFace.id },
    end: { kind: 'offset-from-surface', face: cylFace.name ?? cylFace.id, offset: 4 },
    operation: 'add',
    id: 'conf_rib_add',
  });
  assert.equal(resAdd.checkReport.valid, true);
  const lidVol = brepMassProperties(archLid, 1).volume;
  const combinedVol = brepMassProperties(resAdd.brep, 1).volume;
  assert.ok(Math.abs((combinedVol - lidVol) - ribVol) / ribVol < 0.02, `added rib vol ${combinedVol - lidVol} vs standalone ${ribVol}`);
});

// ============================================================================
// 3. Through-Cylinder Cut-to-Inner-Wall (Up-To-Next)
// ============================================================================

test('extrudeWithConditions: through-cylinder radial cut-to-inner-wall via up-to-next pierces only near wall', () => {
  const pipe = makeHollowCylinder(20, 12, 30, 'pipe');
  const pipeVol = brepMassProperties(pipe, 1).volume;

  const frame = {
    origin: [25, 0, 15],
    uAxis: [0, 1, 0],
    vAxis: [0, 0, 1],
    normal: [-1, 0, 0],
  };

  const analysis = analyzeStartEndConditions({
    target: pipe,
    profile: circleProfile(4),
    frame,
    start: { kind: 'sketch-plane' },
    end: { kind: 'up-to-next' },
    operation: 'cut',
  });
  assert.equal(analysis.feasible, true);
  assert.equal(analysis.endSurfaceKind, 'cylinder');
  assert.ok(analysis.resolvedEndFace, 'expected resolved inner wall face');
  assert.ok(Math.abs(analysis.endDistanceMM - 13) < 0.5, `hit distance ${analysis.endDistanceMM} vs 13`);

  const res = extrudeWithConditions({
    target: pipe,
    profile: circleProfile(4),
    frame,
    start: { kind: 'sketch-plane' },
    end: { kind: 'up-to-next' },
    operation: 'cut',
    id: 'radial_port',
  });
  assert.equal(res.checkReport.valid, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);

  const removed = pipeVol - brepMassProperties(res.brep, 1).volume;
  assert.ok(removed > 350 && removed < 460, `removed volume ${removed} should match single wall (~402 mm^3)`);
});

// ============================================================================
// 4. Planar Start/End Conditions (Offset-From-Plane, Up-To-Surface, Through-All-Both)
// ============================================================================

test('extrudeWithConditions: offset-from-plane start and blind end produce exact volume', () => {
  const res = extrudeWithConditions({
    profile: rectProfile(0, 0, 10, 20),
    start: { kind: 'offset-from-plane', distance: 5 },
    end: { kind: 'blind', distance: 12 },
    operation: 'new-body',
    id: 'off_ext',
  });
  assert.equal(res.checkReport.valid, true);
  assert.equal(res.analysis.startDistanceMM, 5);
  assert.equal(res.analysis.endDistanceMM, 17);
  const vol = brepMassProperties(res.brep, 1).volume;
  assert.ok(Math.abs(vol - 2400) < 1e-3, `expected 2400 mm^3, got ${vol}`);
});

test('extrudeWithConditions: through-all-both cuts completely through target box', () => {
  const box = makeBox(20, 20, 20, 'blk');
  const res = extrudeWithConditions({
    target: box,
    profile: circleProfile(4),
    frame: { origin: [10, 10, 10], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, 1] },
    end: { kind: 'through-all-both' },
    operation: 'cut',
    id: 'thru_hole',
  });
  assert.equal(res.checkReport.valid, true);
  const expectedVol = 8000 - Math.PI * 16 * 20;
  const actualVol = brepMassProperties(res.brep, 1).volume;
  assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-4, `volume ${actualVol} vs ${expectedVol}`);
});

test('extrudeWithConditions: offset-from-surface pocket on planar target face maintains exact clearance', () => {
  const box = makeBox(30, 30, 20, 'base');
  const res = extrudeWithConditions({
    target: box,
    profile: rectProfile(15, 15, 12, 12),
    frame: { origin: [0, 0, 20], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, -1] },
    start: { kind: 'sketch-plane' },
    end: { kind: 'offset-from-surface', face: 'base.bottom', offset: -4 },
    operation: 'cut',
    id: 'pocket_off',
  });
  assert.equal(res.checkReport.valid, true);
  const expectedVol = 30 * 30 * 20 - 12 * 12 * 16;
  const actualVol = brepMassProperties(res.brep, 1).volume;
  assert.ok(Math.abs(actualVol - expectedVol) < 1e-2, `pocket volume ${actualVol} vs ${expectedVol}`);
});

// ============================================================================
// 5. Revolve with Planar/Curved End Condition
// ============================================================================

test('revolveWithConditions: revolves and trims cleanly against planar target face', () => {
  const wall = makeBox(40, 40, 40, 'wall');
  const res = revolveWithConditions({
    target: wall,
    profile: [
      { kind: 'line', start: [5, 5] },
      { kind: 'line', start: [12, 5] },
      { kind: 'line', start: [12, 15] },
      { kind: 'line', start: [5, 15] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angleDeg: 180,
    end: { kind: 'up-to-surface', face: 'wall.side0' },
    operation: 'new-body',
    id: 'rev_trim',
  });
  assert.equal(res.checkReport.valid, true);
  assert.equal(res.endSurfaceKind, 'plane');
});

// ============================================================================
// 6. Structured Refusals
// ============================================================================

test('extrudeWithConditions: refuses missing target, missing face, and invalid blind distance cleanly', () => {
  const box = makeBox(10, 10, 10, 'b');

  const badFace = analyzeStartEndConditions({
    target: box,
    profile: rectProfile(5, 5, 4, 4),
    end: { kind: 'up-to-surface', face: 'b.does_not_exist' },
  });
  assert.equal(badFace.feasible, false);
  assert.throws(
    () => extrudeWithConditions({
      target: box,
      profile: rectProfile(5, 5, 4, 4),
      end: { kind: 'up-to-surface', face: 'b.does_not_exist' },
    }),
    err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'START_END_CONDITION_UNSUPPORTED',
  );

  assert.throws(
    () => extrudeWithConditions({
      profile: rectProfile(5, 5, 4, 4),
      end: { kind: 'up-to-next' },
    }),
    err => err instanceof BrepError,
  );

  assert.throws(
    () => extrudeWithConditions({
      profile: rectProfile(5, 5, 4, 4),
      end: { kind: 'blind', distance: 0 },
    }),
    err => err instanceof BrepError,
  );
});
