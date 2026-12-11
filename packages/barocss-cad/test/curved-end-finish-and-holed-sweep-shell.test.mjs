import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepFromPrismatic,
  prismaticFromProfile,
  revolveProfile,
  transformBrep,
  booleanAnalytic,
  checkBrep,
  brepMassProperties,
  evaluateCadPart,
  massPropertiesOf,
  exportStep,
  importStep,
} from '../dist/index.js';
import { finishBrepEdges } from '../dist/blend/edge-finish.js';

const PART_HEADER = Object.freeze({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {} });
const D = (features) => ({ ...PART_HEADER, features });

function circleProfile(cx, cy, r) {
  return [
    { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
  ];
}

function rectProfile(x0, y0, x1, y1) {
  return [
    { kind: 'line', start: [x0, y0] },
    { kind: 'line', start: [x1, y0] },
    { kind: 'line', start: [x1, y1] },
    { kind: 'line', start: [x0, y1] },
  ];
}

function edgesBetween(brep, reA, reB) {
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const eFaces = new Map();
  for (const ce of brep.coedges) {
    const f = faceById.get(loopFace.get(ce.loop));
    eFaces.set(ce.edge, [...(eFaces.get(ce.edge) ?? []), f.name]);
  }
  return brep.edges.filter(e => {
    const fs = eFaces.get(e.id) ?? [];
    return fs.some(n => reA.test(n)) && fs.some(n => reB.test(n));
  });
}

function assertStepRoundTrip(brep, label, relTol = 1e-4) {
  const step = exportStep(brep, { name: label });
  const imported = importStep(step);
  const chk = checkBrep(imported, { strict: true });
  assert.equal(chk.valid, true, `${label} STEP round-trip invalid: ${chk.issues.join('; ')}`);
  const v0 = brepMassProperties(brep, 1).volume;
  const v1 = brepMassProperties(imported, 1).volume;
  assert.ok(Math.abs(v1 - v0) / v0 < relTol, `${label} STEP volume mismatch: ${v1} vs ${v0}`);
}

test('curved-end general fillet & chamfer: concave tilted rod on round plate trimmed at cylindrical rim', () => {
  const plate = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(0, 0, 20), height: 8, from: 0, tag: 'plate' }), { id: 'plate' });
  const rodRaw = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(0, 0, 5), height: 60, from: -30, tag: 'rod' }), { id: 'rod' });
  const th = 35 * Math.PI / 180, c = Math.cos(th), s = Math.sin(th);
  const rod = transformBrep(rodRaw, { matrix: [c, 0, s, 0, 1, 0, -s, 0, c], offset: [17, 0, 8] });
  const clipCyl = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(0, 0, 20), height: 80, from: -10, tag: 'rim' }), { id: 'rim' });
  const stock = booleanAnalytic(booleanAnalytic(plate, rod, 'union', { id: 'u1' }), clipCyl, 'intersection', { id: 'tr1' });
  const edges = edgesBetween(stock, /plate\.top/, /rod\.side/).map(e => e.name);
  assert.ok(edges.length >= 2);
  const v0 = brepMassProperties(stock, 1).volume;

  const filleted = finishBrepEdges(stock, edges, 0.8, 'fillet', 'f_cyl');
  const chkF = checkBrep(filleted, { strict: true });
  assert.equal(chkF.valid, true, chkF.issues.join('; '));
  const dvF = brepMassProperties(filleted, 1).volume - v0;
  assert.ok(dvF > 0.5 && dvF < 5, `expected positive concave fillet delta, got ${dvF}`);
  assertStepRoundTrip(filleted, 'curved-end-cyl-fillet');

  const chamfered = finishBrepEdges(stock, edges, 0.8, 'chamfer', 'c_cyl');
  const chkC = checkBrep(chamfered, { strict: true });
  assert.equal(chkC.valid, true, chkC.issues.join('; '));
  const dvC = brepMassProperties(chamfered, 1).volume - v0;
  assert.ok(dvC > dvF, `concave chamfer delta (${dvC}) should exceed fillet delta (${dvF})`);
  assertStepRoundTrip(chamfered, 'curved-end-cyl-chamfer');
});

test('curved-end general fillet & chamfer: convex oblique groove ending on cylindrical boss wall & round plate rim', () => {
  // 1. Outside-cylinder clip against a cylindrical boss wall
  const plate = brepFromPrismatic(prismaticFromProfile({ outer: rectProfile(-25, -20, 25, 20), height: 12, from: 0, tag: 'plate' }), { id: 'plate' });
  const boss = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(22, 0, 10), height: 22, from: 0, tag: 'boss' }), { id: 'boss' });
  const withBoss = booleanAnalytic(plate, boss, 'union', { id: 'ub' });
  const cutterRaw = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(0, 0, 5), height: 80, from: -40, tag: 'cut' }), { id: 'cut' });
  const th = 75 * Math.PI / 180, c = Math.cos(th), s = Math.sin(th);
  const cutter = transformBrep(cutterRaw, { matrix: [c, 0, s, 0, 1, 0, -s, 0, c], offset: [-5, 0, 14] });
  const stock = booleanAnalytic(withBoss, cutter, 'difference', { id: 'g3' });
  const edges = edgesBetween(stock, /plate\.top/, /cut\.side/);
  assert.ok(edges.length >= 1);
  const v0 = brepMassProperties(stock, 1).volume;

  const filleted = finishBrepEdges(stock, [edges[0].name], 0.8, 'fillet', 'f_boss');
  assert.equal(checkBrep(filleted, { strict: true }).valid, true);
  const dvF = brepMassProperties(filleted, 1).volume - v0;
  assert.ok(dvF < -1 && dvF > -20, `expected negative convex fillet delta, got ${dvF}`);

  const chamfered = finishBrepEdges(stock, [edges[0].name], 0.8, 'chamfer', 'c_boss');
  assert.equal(checkBrep(chamfered, { strict: true }).valid, true);
  const dvC = brepMassProperties(chamfered, 1).volume - v0;
  assert.ok(dvC < dvF, `convex chamfer delta (${dvC}) should remove more material than fillet (${dvF})`);

  // 2. Convex oblique groove ending at outer cylindrical rim (exact curved EndSurface trim)
  const roundPlate = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(0, 0, 20), height: 12, from: 0, tag: 'plate' }), { id: 'plate' });
  const cutter2Raw = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(0, 0, 6), height: 80, from: -40, tag: 'cut' }), { id: 'cut' });
  const th2 = 72 * Math.PI / 180, c2 = Math.cos(th2), s2 = Math.sin(th2);
  const cutter2 = transformBrep(cutter2Raw, { matrix: [c2, 0, s2, 0, 1, 0, -s2, 0, c2], offset: [0, 0, 14] });
  const grooved = booleanAnalytic(roundPlate, cutter2, 'difference', { id: 'gr' });
  const gEdges = edgesBetween(grooved, /plate\.top/, /cut\.side/);
  const gFillet = finishBrepEdges(grooved, [gEdges[0].name], 0.8, 'fillet', 'f_rim');
  assert.equal(checkBrep(gFillet, { strict: true }).valid, true);
  assert.ok(brepMassProperties(gFillet, 1).volume < brepMassProperties(grooved, 1).volume - 1);
});

test('curved-end general fillet & chamfer: spherical dome (outside-sphere and inside-sphere clips)', () => {
  // 1. Outside-sphere clip: convex oblique groove running into a spherical dome
  const plate = brepFromPrismatic(prismaticFromProfile({ outer: rectProfile(-25, -20, 25, 20), height: 12, from: 0, tag: 'plate' }), { id: 'plate' });
  const sphRaw = revolveProfile({
    id: 'dome',
    profile: [{ kind: 'line', start: [0, -12] }, { kind: 'arc', start: [0, 12], center: [0, 0], direction: 'cw' }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const dome = transformBrep(sphRaw, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [22, 0, 12] });
  const withDome = booleanAnalytic(plate, dome, 'union', { id: 'ud' });
  const cutterRaw = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(0, 0, 5), height: 80, from: -40, tag: 'cut' }), { id: 'cut' });
  const th = 75 * Math.PI / 180, c = Math.cos(th), s = Math.sin(th);
  const cutter = transformBrep(cutterRaw, { matrix: [c, 0, s, 0, 1, 0, -s, 0, c], offset: [-5, 0, 14] });
  const stock = booleanAnalytic(withDome, cutter, 'difference', { id: 'gd' });
  const edges = edgesBetween(stock, /plate\.top/, /cut\.side/);
  const v0 = brepMassProperties(stock, 1).volume;

  const filleted = finishBrepEdges(stock, [edges[0].name], 0.8, 'fillet', 'f_sph_out');
  assert.equal(checkBrep(filleted, { strict: true }).valid, true);
  const dvF = brepMassProperties(filleted, 1).volume - v0;
  assert.ok(dvF < -1);

  const chamfered = finishBrepEdges(stock, [edges[0].name], 0.8, 'chamfer', 'c_sph_out');
  assert.equal(checkBrep(chamfered, { strict: true }).valid, true);
  assert.ok(brepMassProperties(chamfered, 1).volume - v0 < dvF);

  // 2. Inside-sphere clip: concave tilted rod on a hemispherical plate trimmed by sphere
  const hemiSph = revolveProfile({
    id: 'hemi',
    profile: [{ kind: 'line', start: [0, -20] }, { kind: 'arc', start: [0, 20], center: [0, 0], direction: 'cw' }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const slab = brepFromPrismatic(prismaticFromProfile({ outer: rectProfile(-30, -30, 30, 30), height: 10, from: -10, tag: 'plate' }), { id: 'plate' });
  const halfDome = booleanAnalytic(hemiSph, slab, 'intersection', { id: 'hd' });
  const rodRaw = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(0, 0, 5), height: 40, from: -20, tag: 'rod' }), { id: 'rod' });
  const th2 = 25 * Math.PI / 180, c2 = Math.cos(th2), s2 = Math.sin(th2);
  const rod = transformBrep(rodRaw, { matrix: [c2, 0, s2, 0, 1, 0, -s2, 0, c2], offset: [17, 0, 0] });
  const hemiStock = booleanAnalytic(booleanAnalytic(halfDome, rod, 'union', { id: 'us' }), hemiSph, 'intersection', { id: 'ts' });
  const hemiEdges = edgesBetween(hemiStock, /plate\.top/, /rod\.side/).map(e => e.name);
  const hemiFillet = finishBrepEdges(hemiStock, hemiEdges, 0.8, 'fillet', 'f_sph_in');
  assert.equal(checkBrep(hemiFillet, { strict: true }).valid, true);
  assert.ok(brepMassProperties(hemiFillet, 1).volume > brepMassProperties(hemiStock, 1).volume + 0.5);
});

test('shellSwept: bent swept bodies with 1 and 2 holes (open end and closed cavity) match exact analytical volume', () => {
  // 1. Bent circular pipe with 1 coaxial hole, open top end
  const openHoled = evaluateCadPart(D([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, holes: [circleProfile(0, 0, 4)] },
    {
      id: 'sw',
      kind: 'sweep',
      sketch: 'sk',
      path: [
        { kind: 'straight', length: 20 },
        { kind: 'bend', toward: 'x', radius: 30, angle: 90 },
        { kind: 'straight', length: 15 },
      ],
    },
    { id: 'sh', kind: 'shell', target: 'sw', thickness: 2, open: ['sw.s2.top'] },
  ])).outputs.at(-1);
  const chk1 = checkBrep(openHoled.brep, { strict: true });
  assert.equal(chk1.valid, true, chk1.issues.join('; '));
  const L1 = 20 + (Math.PI / 2) * 30 + 15;
  const expectedV1 = Math.PI * (12 ** 2 - 4 ** 2) * L1 - Math.PI * (10 ** 2 - 6 ** 2) * (L1 - 2);
  assert.ok(Math.abs(massPropertiesOf(openHoled).volume - expectedV1) / expectedV1 < 1e-12);
  assert.ok(Math.abs(brepMassProperties(openHoled.brep, 1).volume - expectedV1) / expectedV1 < 1e-12);
  assertStepRoundTrip(openHoled.brep, 'holed-sweep-open');

  // 2. Bent rectangular conduit with 2 circular holes, closed internal cavity (2 shells)
  const closedTwoHole = evaluateCadPart(D([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-16, -10],
      max: [16, 10],
      holes: [circleProfile(-7, 0, 2.5), circleProfile(7, 0, 2.5)],
    },
    {
      id: 'sw',
      kind: 'sweep',
      sketch: 'sk',
      path: [
        { kind: 'straight', length: 18 },
        { kind: 'bend', toward: 'y', radius: 30, angle: 90 },
        { kind: 'straight', length: 18 },
      ],
    },
    { id: 'sh', kind: 'shell', target: 'sw', thickness: 1.5, open: [] },
  ])).outputs.at(-1);
  const chk2 = checkBrep(closedTwoHole.brep, { strict: true });
  assert.equal(chk2.valid, true, chk2.issues.join('; '));
  assert.equal(closedTwoHole.brep.shells.length, 2);
  const L2 = 18 + (Math.PI / 2) * 30 + 18;
  const expectedV2 = (32 * 20 - 2 * Math.PI * 2.5 ** 2) * L2 - (29 * 17 - 2 * Math.PI * 4 ** 2) * (L2 - 3);
  assert.ok(Math.abs(massPropertiesOf(closedTwoHole).volume - expectedV2) / expectedV2 < 1e-12);
  assert.ok(Math.abs(brepMassProperties(closedTwoHole.brep, 1).volume - expectedV2) / expectedV2 < 1e-12);
});

test('shellSwept: pinched dumbbell swept section splitting into 2 disconnected hollow regions (open end & 2-void closed cavity)', () => {
  const dumbbellPts = [
    [-18, -7], [-4, -7], [-4, -1.5], [4, -1.5], [4, -7], [18, -7],
    [18, 7], [4, 7], [4, 1.5], [-4, 1.5], [-4, 7], [-18, 7],
  ];
  const path = [
    { kind: 'straight', length: 16 },
    { kind: 'bend', toward: 'y', radius: 30, angle: 60 },
    { kind: 'straight', length: 16 },
  ];
  const L = 16 + (Math.PI / 3) * 30 + 16;
  // Exact cross-section area of the 2 eroded lobes (including the reflex-corner radius-2 arc pockets at x = ±4):
  // Each lobe is [x in -16..-6] (10x10) plus the lens between x=-6 and the two circles centered at (-4, ±1.5) of R=2.
  const y0 = 1.5, t = 2;
  const xMeet = Math.sqrt(t * t - y0 * y0);
  const circIntegral = 0.5 * (y0 * xMeet + t * t * Math.asin(y0 / t));
  const extraPerLobe = 2 * (t * y0 - circIntegral);
  const aOut = 2 * 14 * 14 + 8 * 3;
  const aIn = 2 * (10 * 10 + extraPerLobe);

  // 1. Open end: both hollow lobes cut cleanly through the open top face
  const openSplit = evaluateCadPart(D([
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: dumbbellPts },
    { id: 'sw', kind: 'sweep', sketch: 'sk', path },
    { id: 'sh', kind: 'shell', target: 'sw', thickness: t, open: ['sw.s2.top'] },
  ])).outputs.at(-1);
  const chkOpen = checkBrep(openSplit.brep, { strict: true });
  assert.equal(chkOpen.valid, true, chkOpen.issues.join('; '));
  const expOpen = aOut * L - aIn * (L - t);
  assert.ok(Math.abs(massPropertiesOf(openSplit).volume - expOpen) / expOpen < 1e-12);
  assert.ok(Math.abs(brepMassProperties(openSplit.brep, 1).volume - expOpen) / expOpen < 1e-12);
  assertStepRoundTrip(openSplit.brep, 'split-hollow-sweep-open');

  // 2. Closed cavity: 1 outer shell + 2 disjoint internal void shells = 3 shells
  const closedSplit = evaluateCadPart(D([
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: dumbbellPts },
    { id: 'sw', kind: 'sweep', sketch: 'sk', path },
    { id: 'sh', kind: 'shell', target: 'sw', thickness: t, open: [] },
  ])).outputs.at(-1);
  const chkClosed = checkBrep(closedSplit.brep, { strict: true });
  assert.equal(chkClosed.valid, true, chkClosed.issues.join('; '));
  assert.equal(closedSplit.brep.shells.length, 3);
  const expClosed = aOut * L - aIn * (L - 2 * t);
  assert.ok(Math.abs(massPropertiesOf(closedSplit).volume - expClosed) / expClosed < 1e-12);
  assert.ok(Math.abs(brepMassProperties(closedSplit.brep, 1).volume - expClosed) / expClosed < 1e-12);
});
