import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError,
  brepMassProperties,
  buildBrep,
  CadPartError,
  checkBrep,
  evaluateCadPart,
  exportStep,
  finishBrepEdges,
  importStep,
  lineCurve,
  massPropertiesOf,
  outputOf,
} from '../dist/index.js';
import { saddleBlock } from './setback-fixtures.mjs';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const near = (actual, expected, rel = 1e-6) => Math.abs(actual - expected) <= rel * Math.max(1, Math.abs(expected));

function findEdgeBetween(brep, p1, p2) {
  const vp = new Map(brep.vertices.map(v => [v.id, v.point]));
  return brep.edges.find(e => {
    const a = vp.get(e.vertices[0]);
    const b = vp.get(e.vertices[1]);
    return (Math.hypot(a[0] - p1[0], a[1] - p1[1], a[2] - p1[2]) < 1e-6 && Math.hypot(b[0] - p2[0], b[1] - p2[1], b[2] - p2[2]) < 1e-6)
      || (Math.hypot(b[0] - p1[0], b[1] - p1[1], b[2] - p1[2]) < 1e-6 && Math.hypot(a[0] - p2[0], a[1] - p2[1], a[2] - p2[2]) < 1e-6);
  });
}

test('DAG phased mixed-convexity vertex blends: 3-wave multi-corner chain, 6-edge L-boss corner, and 2-edge mixed step corner', () => {
  // 1. 3-wave multi-corner DAG chain where edge E is odd at V1 (10,5,20) and majority at V2 (10,18,20)
  const stepBlock = evaluateCadPart(doc([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b0', kind: 'extrude', sketch: 's0', height: 10 },
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 5], max: [10, 25] },
    { id: 'b1', kind: 'extrude', sketch: 's1', height: 20, from: 10 },
    { id: 's2', kind: 'sketch', profile: 'rectangle', min: [10, 5], max: [30, 18] },
    { id: 'b2', kind: 'extrude', sketch: 's2', height: 10, from: 10 },
    { id: 'u1', kind: 'union', target: 'b0', tool: 'b1' },
    { id: 'u2', kind: 'union', target: 'u1', tool: 'b2' },
  ])).outputs[0].brep;

  const E = findEdgeBetween(stepBlock, [10, 5, 20], [10, 18, 20]);
  const C1 = findEdgeBetween(stepBlock, [10, 5, 20], [10, 5, 30]);
  const C2 = findEdgeBetween(stepBlock, [10, 5, 20], [30, 5, 20]);
  const C3 = findEdgeBetween(stepBlock, [10, 18, 20], [30, 18, 20]);
  const Evert = findEdgeBetween(stepBlock, [10, 18, 10], [10, 18, 20]);
  assert.ok(E && C1 && C2 && C3 && Evert, 'all 5 chain edges found');

  const baseVol = brepMassProperties(stepBlock, 1).volume;
  const f3w = finishBrepEdges(stepBlock, [E.name, C1.name, C2.name, C3.name, Evert.name], 1.5, 'fillet', 'f3w');
  const rep3w = checkBrep(f3w, { strict: true });
  assert.equal(rep3w.valid, true, `3-wave DAG fillet invalid: ${rep3w.issues.join('; ')}`);
  const vol3w = brepMassProperties(f3w, 1).volume;
  assert.ok(Math.abs(vol3w - baseVol) > 5, 'fillet materially modifies volume');
  const rt3w = importStep(exportStep(f3w));
  assert.equal(checkBrep(rt3w, { strict: true }).valid, true, '3-wave DAG STEP round-trip strict valid');

  // 2. 6-edge mixed convex/concave L-boss vertex (3 convex + 3 concave meeting at (15,15,10))
  const lBoss = evaluateCadPart(doc([
    { id: 'sk1', kind: 'sketch', profile: 'polygon', points: [[0, 0], [30, 0], [30, 15], [15, 15], [15, 30], [0, 30]] },
    { id: 'b1', kind: 'extrude', sketch: 'sk1', height: 10 },
    { id: 'sk2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [15, 15] },
    { id: 'b2', kind: 'extrude', sketch: 'sk2', height: 10, from: 10 },
    { id: 'u', kind: 'union', target: 'b1', tool: 'b2' },
  ])).outputs[0].brep;
  const vpL = new Map(lBoss.vertices.map(v => [v.id, v.point]));
  const edgesAt15 = lBoss.edges.filter(e => {
    const a = vpL.get(e.vertices[0]), b = vpL.get(e.vertices[1]);
    return Math.hypot(a[0] - 15, a[1] - 15, a[2] - 10) < 1e-6 || Math.hypot(b[0] - 15, b[1] - 15, b[2] - 10) < 1e-6;
  }).map(e => e.name);
  assert.equal(edgesAt15.length, 6, '6 mixed edges meet at (15,15,10)');
  const f6 = finishBrepEdges(lBoss, edgesAt15, 1.5, 'fillet', 'flb6');
  const rep6 = checkBrep(f6, { strict: true });
  assert.equal(rep6.valid, true, `6-edge L-boss mixed blend invalid: ${rep6.issues.join('; ')}`);
  assert.equal(checkBrep(importStep(exportStep(f6)), { strict: true }).valid, true, '6-edge L-boss STEP round-trip valid');

  // 3. 2-edge mixed convex/concave step corner (1 vertical convex + 1 horizontal concave foot edge)
  const boss = evaluateCadPart(doc([
    { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'b1', kind: 'extrude', sketch: 'sk1', height: 10 },
    { id: 'sk2', kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [20, 20] },
    { id: 'b2', kind: 'extrude', sketch: 'sk2', height: 10, from: 10 },
    { id: 'u', kind: 'union', target: 'b1', tool: 'b2' },
  ])).outputs[0].brep;
  const eVert = findEdgeBetween(boss, [20, 20, 10], [20, 20, 20]);
  const eFoot = findEdgeBetween(boss, [20, 5, 10], [20, 20, 10]);
  assert.ok(eVert && eFoot);
  const f2 = finishBrepEdges(boss, [eVert.name, eFoot.name], 1.5, 'fillet', 'f2m');
  assert.equal(checkBrep(f2, { strict: true }).valid, true, '2-edge mixed corner strict valid');

  // 4. Non-orthogonal hyperbolic 4-edge saddle refuses cleanly with structured VERTEX_BLEND_UNSUPPORTED
  const saddle = saddleBlock({ buildBrep, lineCurve }, 'saddle', 20, 10, 2);
  const centre = saddle.vertices.find(v => v.point[0] === 0 && v.point[1] === 0 && v.point[2] === 10);
  const mixed4 = saddle.edges.filter(e => e.vertices.includes(centre.id)).map(e => e.name);
  assert.throws(
    () => finishBrepEdges(saddle, mixed4, 1, 'fillet', 'fsad'),
    err => err instanceof BrepError && err.details?.diagnostic?.diagnosticCode === 'VERTEX_BLEND_UNSUPPORTED',
  );
});

test('off-axis partial-turn curved & holed revolved shells: 90/120/180/270 deg, open/closed/mixed ends, and opened side wall', () => {
  // 1. 90-deg toroidal elbow, both ends open (exact closed-form mass + STEP round-trip)
  {
    const R = 30, r = 8, t = 2;
    const snap = evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [R, 0], radius: r },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 90 },
      { id: 'sh', kind: 'shell', target: 'rv', thickness: t, open: ['rv.start', 'rv.end'] },
    ]));
    const out = outputOf(snap, 'sh');
    const rep = checkBrep(out.brep, { strict: true });
    assert.equal(rep.valid, true, `90-deg elbow invalid: ${rep.issues.join('; ')}`);
    const exact = 0.25 * 2 * Math.PI * Math.PI * R * (r * r - (r - t) * (r - t));
    assert.ok(near(massPropertiesOf(out, 1).volume, exact, 1e-9), 'closed-form volume exact');
    assert.ok(near(brepMassProperties(out.brep, 1).volume, exact, 1e-6), 'B-rep volume exact');
    assert.equal(checkBrep(importStep(exportStep(out.brep)), { strict: true }).valid, true, '90-deg elbow STEP round-trip valid');
  }

  // 2. 180-deg circular revolve completely closed (2-shell manifold cavity)
  {
    const R = 30, r = 8, t = 2;
    const snap = evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [R, 0], radius: r },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 180 },
      { id: 'sh', kind: 'shell', target: 'rv', thickness: t, open: [] },
    ]));
    const out = outputOf(snap, 'sh');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(out.brep.shells.length, 2, 'outer shell + internal cavity shell');
    const solidVol = 0.5 * 2 * Math.PI * Math.PI * R * r * r;
    const shellVol = brepMassProperties(out.brep, 1).volume;
    const openEndsVol = 0.5 * 2 * Math.PI * Math.PI * R * (r * r - (r - t) * (r - t));
    // Closed shell retains both 2mm end cap walls, so shellVol > openEndsVol and < solidVol
    assert.ok(shellVol > openEndsVol && shellVol < solidVol, `closed shell vol ${shellVol} between ${openEndsVol} and ${solidVol}`);
  }

  // 3. 180-deg circular revolve with one end closed and one end open
  {
    const snap = evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [30, 0], radius: 8 },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 180 },
      { id: 'sh', kind: 'shell', target: 'rv', thickness: 2, open: ['rv.end'] },
    ]));
    const out = outputOf(snap, 'sh');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(out.brep.shells.length, 1);
  }

  // 4. 270-deg C-collar (theta > 180 deg) completely closed — verifies local end trims never clip opposite side
  {
    const R = 30, r = 8, t = 2;
    const snap = evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [R, 0], radius: r },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 270 },
      { id: 'sh', kind: 'shell', target: 'rv', thickness: t, open: [] },
    ]));
    const out = outputOf(snap, 'sh');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(out.brep.shells.length, 2);
    const openEnds270 = 0.75 * 2 * Math.PI * Math.PI * R * (r * r - (r - t) * (r - t));
    const v270 = brepMassProperties(out.brep, 1).volume;
    // Two 2mm planar end caps add ~2 * pi * (r-t)^2 * t ≈ 452 mm^3 over the open-ends tube volume
    const capApprox = 2 * Math.PI * (r - t) * (r - t) * t;
    assert.ok(Math.abs((v270 - openEnds270) - capApprox) < 25, `270-deg closed cap delta ${(v270 - openEnds270).toFixed(2)} vs ~${capApprox.toFixed(2)}`);
  }

  // 5. 180-deg arched profile trough with opened bottom side wall
  {
    const snap = evaluateCadPart(doc([
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [20, 0] },
          { kind: 'line', start: [36, 0] },
          { kind: 'arc', start: [36, 12], center: [28, 12], direction: 'ccw' },
          { kind: 'line', start: [20, 12] },
        ],
      },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 180 },
      { id: 'sh', kind: 'shell', target: 'rv', thickness: 2, open: ['rv.side0'] },
    ]));
    const out = outputOf(snap, 'sh');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    assert.equal(checkBrep(importStep(exportStep(out.brep)), { strict: true }).valid, true);
  }

  // 6. 120-deg holed annular curved elbow (both ends open, exact analytical volume)
  {
    const R = 30, rOut = 10, rIn = 4, t = 1.5;
    const snap = evaluateCadPart(doc([
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'circle',
        center: [R, 0],
        radius: rOut,
        holes: [[{ kind: 'arc', start: [R + rIn, 0], center: [R, 0], direction: 'cw' }]],
      },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 120 },
      { id: 'sh', kind: 'shell', target: 'rv', thickness: t, open: ['rv.start', 'rv.end'] },
    ]));
    const out = outputOf(snap, 'sh');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    const exact = (120 / 360) * 2 * Math.PI * Math.PI * R * ((rOut * rOut - rIn * rIn) - ((rOut - t) ** 2 - (rIn + t) ** 2));
    assert.ok(near(massPropertiesOf(out, 1).volume, exact, 1e-8));
    assert.ok(near(brepMassProperties(out.brep, 1).volume, exact, 1e-6));
  }

  // 7. Refusals: wall too thick -> SHELL_NO_HOLLOW; unknown open face -> SELECTION
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [30, 0], radius: 5 },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 90 },
      { id: 'sh', kind: 'shell', target: 'rv', thickness: 6, open: ['rv.start', 'rv.end'] },
    ])),
    err => err instanceof CadPartError && err.code === 'PARAMETER',
  );
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [30, 0], radius: 8 },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 90 },
      { id: 'sh', kind: 'shell', target: 'rv', thickness: 2, open: ['rv.nonexistent'] },
    ])),
    err => err instanceof CadPartError && err.code === 'SELECTION',
  );
});

test('open-face shell refuses wall exceeding body thickness instead of silent no-op (#4189)', () => {
  // 1. 360-deg revolved solid (28 mm tall, offset and axis-touching) with open side face and wall=50 mm > 28 mm
  for (const [minX, maxX] of [[10, 38], [0, 28]]) {
    const sk = { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [minX, 0], max: [maxX, 28] };
    const rv = { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 };
    const baseVol = massPropertiesOf(outputOf(evaluateCadPart(doc([sk, rv])), 'rv'), 1).volume;
    const thinVol = massPropertiesOf(outputOf(evaluateCadPart(doc([sk, rv, { id: 'sh', kind: 'shell', target: 'rv', thickness: 2, open: ['rv.side0'] }])), 'sh'), 1).volume;
    assert.ok(thinVol > 0 && thinVol < baseVol * 0.5, `thin shell must hollow solid (${thinVol} vs ${baseVol})`);
    assert.throws(
      () => evaluateCadPart(doc([sk, rv, { id: 'sh', kind: 'shell', target: 'rv', thickness: 50, open: ['rv.side0'] }])),
      err => err instanceof CadPartError && err.code === 'PARAMETER' && /leaves no hollow/i.test(err.message),
    );
  }
  // 2. 180-deg partial revolved solid with open side face and wall=50 mm > 28 mm
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [38, 28] },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 180 },
      { id: 'sh', kind: 'shell', target: 'rv', thickness: 50, open: ['rv.side0'] },
    ])),
    err => err instanceof CadPartError && err.code === 'PARAMETER' && /leaves no hollow/i.test(err.message),
  );
  // 3. Prismatic upright solid (20×100×100) with open side face (side3 along x=0) and wall=30 mm > 20 mm thickness
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 100] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 100 },
      { id: 'sh', kind: 'shell', target: 'ex', thickness: 30, open: ['ex.side3'] },
    ])),
    err => err instanceof CadPartError && err.code === 'PARAMETER' && /leaves no hollow/i.test(err.message),
  );
});
