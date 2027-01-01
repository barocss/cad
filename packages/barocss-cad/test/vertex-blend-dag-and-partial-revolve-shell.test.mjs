import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  BrepError,
  brepFromPrismatic,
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
  prismaticFromProfile,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';
import { finishTopology, closedLoop, components } from '../dist/blend/edge-finish-rings.js';
import { makeNonFiniteValues } from './helpers/adversarial-fixtures.mjs';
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

function watertightMesh(b) {
  const m = tessellateBrep(b, { segmentsPerQuarter: 16 }), p = m.positions, ix = m.indices, he = new Map(), key = i => p[i * 3] + ',' + p[i * 3 + 1] + ',' + p[i * 3 + 2];
  for (let t = 0; t < ix.length; t += 3) for (let e = 0; e < 3; e++) { const s = key(ix[t + e]) + '>' + key(ix[t + (e + 1) % 3]); he.set(s, (he.get(s) ?? 0) + 1); }
  return [...he].every(([s, n]) => { const [x, y] = s.split('>'); return he.get(y + '>' + x) === n; });
}

// Helper: Mug model (Cylinder Ø60×70 -> top-open Shell 3 mm + XZ arc Pipe Ø10 via sweep-curve + Union)
function buildMugCylinderPipeUnion() {
  const cylDoc = part('mug').cylinder({ r: 30, h: 70 }).doc;
  const shellBrep = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      ...cylDoc.features,
      { id: 'sh', kind: 'shell', target: 'extrude1', thickness: 3, open: ['extrude1.top'] },
    ],
  }).outputs[0].brep;
  const dx = Math.sqrt(20.3 * 20.3 - 20.25 * 20.25);
  const cx = 28.0 + dx, cz = 33.65, R = 20.3;
  const halfAngle = Math.atan2(20.25, -dx);
  const nSpans = 2, dTheta = (2 * halfAngle) / nSpans, wMid = Math.cos(dTheta / 2), rMid = R / wMid;
  const pts = [], wts = [], knots = [0, 0, 0];
  for (let i = 0; i < nSpans; i++) {
    const th0 = halfAngle - i * dTheta, th1 = halfAngle - (i + 1) * dTheta, thM = 0.5 * (th0 + th1);
    if (i === 0) { pts.push([cx + R * Math.cos(th0), 0, cz + R * Math.sin(th0)]); wts.push(1); }
    pts.push([cx + rMid * Math.cos(thM), 0, cz + rMid * Math.sin(thM)]); wts.push(wMid);
    pts.push([cx + R * Math.cos(th1), 0, cz + R * Math.sin(th1)]); wts.push(1);
    const k = (i + 1) / nSpans;
    if (i < nSpans - 1) knots.push(k, k); else knots.push(1, 1, 1);
  }
  const pipeBrep = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
      { id: 'p', kind: 'sweep-curve', sketch: 's', path: { degree: 2, knots, controlPoints: pts, weights: wts } },
    ],
  }).outputs[0].brep;
  const mug = booleanAnalytic(shellBrep, pipeBrep, 'union');
  assert.equal(checkBrep(mug, { strict: true }).valid, true);
  const topo = finishTopology(mug);
  const isSaddle = e => {
    const fs = topo.facesOf(e).map(fid => mug.faces.find(f => f.id === fid).name);
    return fs.some(n => n.includes('extrude1.side')) && fs.some(n => n.includes('p.side'));
  };
  const topSaddle = mug.edges.filter(e => isSaddle(e) && topo.ends(e)[0].x[2] > 40);
  const botSaddle = mug.edges.filter(e => isSaddle(e) && topo.ends(e)[0].x[2] < 30);
  return { mug, topSaddle, botSaddle };
}

test('saddle fillet & chamfer on shelled cylinder unioned with curved sweep-curve pipe (#5486)', () => {
  const { mug, topSaddle, botSaddle } = buildMugCylinderPipeUnion();
  // Clean 4-quadrant sweep-curve pipe produces >= 4 G1-continuous closed saddle edges per junction.
  assert.ok(topSaddle.length >= 4 && botSaddle.length >= 4, `expected >= 4 saddle edges per loop, got top=${topSaddle.length} bot=${botSaddle.length}`);
  const mugTopo = finishTopology(mug);
  const saddleAdj = (e, o) => mugTopo.ends(e).some(end => mugTopo.continues(e, end).some(x => x.id === o.id));
  const topComps = components(topSaddle, saddleAdj);
  const botComps = components(botSaddle, saddleAdj);
  assert.equal(topComps.length, 1, 'top saddle edges must form 1 connected loop');
  assert.ok(closedLoop(topComps[0]), 'top saddle component must be a closed loop');
  assert.equal(botComps.length, 1, 'bottom saddle edges must form 1 connected loop');
  assert.ok(closedLoop(botComps[0]), 'bottom saddle component must be a closed loop');
  const baseVol = brepMassProperties(mug, 1).volume;
  const before = structuredClone(mug);

  // 1. Single-seed R2 fillet on top closed saddle loop
  const fTop = finishBrepEdges(mug, [topSaddle[0].name], 2, 'fillet', 'fTop');
  const chkTop = checkBrep(fTop, { strict: true });
  assert.equal(chkTop.valid, true, JSON.stringify(chkTop.issues));
  assert.equal(fTop.bodies.length, 1);
  assert.equal(fTop.shells.length, 1);
  assert.equal(fTop.shells[0].closed, true);
  assert.ok(chkTop.maximumEdgeSurfaceGap <= 1e-5, `gap ${chkTop.maximumEdgeSurfaceGap}`);
  assert.ok(watertightMesh(fTop));
  const deltaTop = brepMassProperties(fTop, 1).volume - baseVol;
  // Concave R2 fillet around Ø10 pipe adds ~2*pi*5*(1-pi/4)*4 ≈ 27 mm³ (slightly less on curved cylinder wall)
  assert.ok(deltaTop > 20 && deltaTop < 30, `expected concave R2 delta in (20, 30) mm³, got ${deltaTop}`);
  assert.deepEqual(mug, before, 'source B-rep must not be mutated');

  // 2. Both top + bottom saddle loops together in one feature (symmetry: deltaBoth ≈ 2 * deltaTop)
  const fBoth = finishBrepEdges(mug, [topSaddle[0].name, botSaddle[0].name], 2, 'fillet', 'fBoth');
  const chkBoth = checkBrep(fBoth, { strict: true });
  assert.equal(chkBoth.valid, true, JSON.stringify(chkBoth.issues));
  assert.ok(chkBoth.maximumEdgeSurfaceGap <= 1e-5);
  const deltaBoth = brepMassProperties(fBoth, 1).volume - baseVol;
  assert.ok(Math.abs(deltaBoth - 2 * deltaTop) < 0.2, `expected deltaBoth ${deltaBoth} ≈ 2 * ${deltaTop}`);

  // 3. Chamfer 1.5 mm on the closed saddle loop (exercises nearest-branch seam crossing in chamfer solveAt)
  const cTop = finishBrepEdges(mug, [topSaddle[0].name], 1.5, 'chamfer', 'cTop');
  const chkC = checkBrep(cTop, { strict: true });
  assert.equal(chkC.valid, true, JSON.stringify(chkC.issues));
  assert.ok(chkC.maximumEdgeSurfaceGap <= 1e-5);
  const deltaChamfer = brepMassProperties(cTop, 1).volume - baseVol;
  assert.ok(deltaChamfer > 30 && deltaChamfer < 48, `expected concave chamfer delta in (30, 48) mm³, got ${deltaChamfer}`);

  // 4. Tilted / off-origin frame invariance (Pillar 2)
  const ca = Math.cos(0.4), sa = Math.sin(0.4), cb = Math.cos(0.6), sb = Math.sin(0.6);
  const tilted = transformBrep(mug, {
    matrix: [ca, sa * sb, sa * cb, 0, cb, -sb, -sa, ca * sb, ca * cb],
    offset: [17, -11, 23],
  });
  const fTilted = finishBrepEdges(tilted, [topSaddle[0].name], 2, 'fillet', 'fTilted');
  const chkTilted = checkBrep(fTilted, { strict: true });
  assert.equal(chkTilted.valid, true, JSON.stringify(chkTilted.issues));
  const deltaTilted = brepMassProperties(fTilted, 1).volume - brepMassProperties(tilted, 1).volume;
  assert.ok(Math.abs(deltaTilted - deltaTop) < 0.05, `tilted delta ${deltaTilted} vs axis-aligned ${deltaTop}`);

  // 5. Non-finite / non-positive radius refusal (Pillar 3)
  for (const bad of [...makeNonFiniteValues(), 0, -2]) {
    assert.throws(() => finishBrepEdges(mug, [topSaddle[0].name], bad, 'fillet', 'badR'), err => err instanceof BrepError);
  }
  assert.deepEqual(mug, before);
});

test('continues keeps G1 subdivided curved SSI saddle loops intact under spline-fit tangent noise while rejecting real kinks (#5486)', () => {
  const { mug, topSaddle } = buildMugCylinderPipeUnion();
  const perturbed = structuredClone(mug);
  const topIds = new Set(topSaddle.map(e => e.id));
  for (let i = 0; i < perturbed.edges.length; i++) {
    const e = perturbed.edges[i];
    if (!topIds.has(e.id) || e.curve.controlPoints.length < 4) continue;
    const cps = e.curve.controlPoints;
    const p0 = cps[0], p1 = cps[1];
    const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
    cps[1] = [p1[0] + 0.002 * segLen, p1[1], p1[2]];
  }
  const topo = finishTopology(perturbed);
  const pTop = perturbed.edges.filter(e => topIds.has(e.id));
  const comps = components(pTop, (e, o) => topo.ends(e).some(end => topo.continues(e, end).some(x => x.id === o.id)));
  assert.equal(comps.length, 1, `expected single connected closed saddle loop, got ${comps.length} open/split components`);
  assert.ok(closedLoop(comps[0]), 'subdivided saddle loop with 0.1 deg SSI tangent noise must remain a closed loop');

  const prism = (outer, h, tag) => brepFromPrismatic(prismaticFromProfile({ outer, height: h, tag }), { id: tag });

  // Negative check: straight edges with a 0.5 deg kink must NOT be merged by continues
  const ang = 0.5 * Math.PI / 180;
  const kinkPoly = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [10, 0] },
    { kind: 'line', start: [20, 10 * Math.tan(ang)] },
    { kind: 'line', start: [20, 10] },
    { kind: 'line', start: [0, 10] },
  ];
  const kinkBox = prism(kinkPoly, 5, 'k');
  const kTopo = finishTopology(kinkBox);
  const e0 = kinkBox.edges.find(e => e.name === 'k.side0|k.top');
  const e1 = kinkBox.edges.find(e => e.name === 'k.side1|k.top');
  assert.ok(e0 && e1);
  const sharedV = e0.vertices.find(v => e1.vertices.includes(v));
  const end0 = kTopo.ends(e0).find(x => x.v === sharedV);
  assert.equal(kTopo.continues(e0, end0).some(x => x.id === e1.id), false, '0.5 deg straight-edge kink must not continue');

  // Negative check: two circular arcs on a shared planar face meeting at a 0.5 deg kink must NOT continue
  // (their cylinder normals differ by 0.5 deg, so sameSurfPair is false and strict 1e-9 tangent guard applies).
  const arcR = 20;
  const c2x = arcR - arcR * Math.cos(ang), c2y = arcR + arcR * Math.sin(ang);
  const arcKinkProfile = [
    { kind: 'arc', start: [0, 0], center: [0, arcR], direction: 'ccw' },
    { kind: 'arc', start: [arcR, arcR], center: [c2x, c2y], direction: 'ccw' },
    { kind: 'line', start: [c2x, c2y + arcR] },
    { kind: 'line', start: [-10, c2y + arcR] },
    { kind: 'line', start: [-10, 0] },
  ];
  const arcKinkBox = prism(arcKinkProfile, 8, 'ak');
  const akTopo = finishTopology(arcKinkBox);
  const a0 = arcKinkBox.edges.find(e => e.name === 'ak.side0|ak.top');
  const a1 = arcKinkBox.edges.find(e => e.name === 'ak.side1|ak.top');
  assert.ok(a0 && a1);
  const akV = a0.vertices.find(v => a1.vertices.includes(v));
  const akEnd0 = akTopo.ends(a0).find(x => x.v === akV);
  assert.equal(akTopo.continues(a0, akEnd0).some(x => x.id === a1.id), false, '0.5 deg curved-arc kink must not continue');
});

test('revolve + open shell supports cubic bezier profiles and refuses folding thickness (#5878)', () => {
  const decanterProfile = [
    { kind: 'line', start: [0, 0] },
    { kind: 'nurbs', start: [24, 0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[24, 0], [32, 18], [28, 42], [14, 58]], weights: [1, 1, 1, 1] },
    { kind: 'arc', start: [14, 58], center: [26.5, 63.357142857142854], direction: 'cw' },
    { kind: 'line', start: [16, 72] },
    { kind: 'line', start: [0, 72] },
  ];
  const makeDecanter = (t, open = ['rv.side3']) => doc([
    { id: 'sk', kind: 'sketch', profile: 'loop', segments: decanterProfile },
    { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    { id: 'sh', kind: 'shell', target: 'rv', thickness: t, open },
  ]);
  const s1 = evaluateCadPart(makeDecanter(1.0));
  const s25 = evaluateCadPart(makeDecanter(2.5));
  const o1 = outputOf(s1, 'sh');
  const o25 = outputOf(s25, 'sh');
  assert.equal(checkBrep(o1.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(o25.brep, { strict: true }).valid, true);
  const v1 = brepMassProperties(o1.brep, 1).volume;
  const v25 = brepMassProperties(o25.brep, 1).volume;
  assert.ok(v1 > 10000 && v25 > 2.2 * v1, `expected shell volume to grow with thickness (${v1} vs ${v25})`);
  // Wall exceeding neck radius (r=14 mm at y=58, t=15 mm) collapses across the revolve axis -> SHELL_NO_HOLLOW
  assert.throws(
    () => evaluateCadPart(makeDecanter(15)),
    err => err instanceof CadPartError && /SHELL_NO_HOLLOW|OFFSET_FOLDS/.test(err.message),
  );
  // Tight convex cubic bezier wall (r>=22 mm, inward curvature radius < 8 mm) genuinely folds -> OFFSET_FOLDS
  const tightBezierProfile = [
    { kind: 'line', start: [0, 0] },
    { kind: 'nurbs', start: [22, 0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[22, 0], [34, 4], [34, 12], [22, 16]], weights: [1, 1, 1, 1] },
    { kind: 'line', start: [22, 16] },
    { kind: 'line', start: [0, 16] },
  ];
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 'sk', kind: 'sketch', profile: 'loop', segments: tightBezierProfile },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
      { id: 'sh', kind: 'shell', target: 'rv', thickness: 8, open: ['rv.side2'] },
    ])),
    err => err instanceof CadPartError && /OFFSET_FOLDS/.test(err.message),
  );
});

test('tapered smooth loft open shell, rail-revolve #1..#4 open shell, and replace-face fillet overhang shell (#6481, #6494, #6503)', () => {
  // 1. #6481: 3-section tapered smooth loft + open=[top, bottom] keeps exact planar grounding (`min_z === 0`, `max_z === 44`)
  const makeRoundedRectLoop = (w, h, r) => [
    { kind: 'line', start: [-w / 2 + r, -h / 2] },
    { kind: 'arc', start: [w / 2 - r, -h / 2], center: [w / 2 - r, -h / 2 + r], direction: 'ccw' },
    { kind: 'line', start: [w / 2, -h / 2 + r] },
    { kind: 'arc', start: [w / 2, h / 2 - r], center: [w / 2 - r, h / 2 - r], direction: 'ccw' },
    { kind: 'line', start: [w / 2 - r, h / 2] },
    { kind: 'arc', start: [-w / 2 + r, h / 2], center: [-w / 2 + r, h / 2 - r], direction: 'ccw' },
    { kind: 'line', start: [-w / 2, h / 2 - r] },
    { kind: 'arc', start: [-w / 2, -h / 2 + r], center: [-w / 2 + r, -h / 2 + r], direction: 'ccw' },
  ];
  const loft6481 = evaluateCadPart(doc([
    { id: 's0', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'loop', segments: makeRoundedRectLoop(90, 60, 12) },
    { id: 's1', kind: 'sketch', plane: { origin: [0, 0, 22], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'loop', segments: makeRoundedRectLoop(76, 48, 10) },
    { id: 's2', kind: 'sketch', plane: { origin: [0, 0, 44], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'loop', segments: makeRoundedRectLoop(62, 38, 8) },
    { id: 'lf', kind: 'loft', sections: [{ sketch: 's0' }, { sketch: 's1' }, { sketch: 's2' }], smooth: true },
    { id: 'sh', kind: 'shell', target: 'lf', thickness: 2, open: ['lf.cap0', 'lf.cap1'] },
  ]));
  const sh6481 = outputOf(loft6481, 'sh').brep;
  assert.equal(checkBrep(sh6481, { strict: true }).valid, true);
  const zs6481 = sh6481.vertices.map(v => v.point[2]);
  assert.ok(Math.abs(Math.min(...zs6481) - 0) <= 1e-4, `expected flush bottom rim z=0, got ${Math.min(...zs6481)}`);
  assert.ok(Math.abs(Math.max(...zs6481) - 44) <= 1e-4, `expected flush top rim z=44, got ${Math.max(...zs6481)}`);
  // Signed rim cap normals (+Z on top rim, -Z on bottom rim)
  const planarRims = sh6481.faces.filter(f => /_(top|bot)_rim$/.test(f.id));
  assert.equal(planarRims.length, 2, 'expected top and bottom planar rim faces');
  const rimZs = planarRims.map(f => {
    const cps = f.surface.controlPoints;
    const p00 = cps[0][0];
    const p10 = cps[cps.length - 1][0];
    const p01 = cps[0][cps[0].length - 1];
    const du = [p10[0] - p00[0], p10[1] - p00[1], p10[2] - p00[2]];
    const dv = [p01[0] - p00[0], p01[1] - p00[1], p01[2] - p00[2]];
    const nz = du[0] * dv[1] - du[1] * dv[0];
    const mag = Math.hypot(du[1] * dv[2] - du[2] * dv[1], du[2] * dv[0] - du[0] * dv[2], nz);
    return (f.sense === 'reversed' ? -1 : 1) * (nz / mag);
  }).sort((a, b) => a - b);
  assert.ok(rimZs[0] <= -1 + 1e-6 && rimZs[1] >= 1 - 1e-6, `expected signed rim normals [-1, +1], got ${JSON.stringify(rimZs)}`);

  // Excessive thickness on tapered smooth loft refuses cleanly with WALL_TOO_THIN / PARAMETER
  assert.throws(
    () => evaluateCadPart(doc([
      { id: 's0', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'loop', segments: makeRoundedRectLoop(40, 24, 6) },
      { id: 's1', kind: 'sketch', plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'loop', segments: makeRoundedRectLoop(30, 16, 4) },
      { id: 'lf', kind: 'loft', sections: [{ sketch: 's0' }, { sketch: 's1' }], smooth: true },
      { id: 'sh', kind: 'shell', target: 'lf', thickness: 12, open: ['lf.cap0', 'lf.cap1'] },
    ])),
    err => err instanceof CadPartError && /WALL_TOO_THIN|OFFSET_FOLDS|no hollow/i.test(err.message),
  );

  // 2. #6494: rail-revolve dome (`open=['rr.side1']` expanding `rr.side1#1..#4`) shells cleanly with flush `min_z === 0`
  const xzPlane = { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
  const xyPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const domeProf = [
    { kind: 'line', start: [0, 0] },
    { kind: 'nurbs', start: [24, 0], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[24, 0], [24, 14], [12, 26], [0, 26]], weights: [1, 1, 1, 1] },
    { kind: 'line', start: [0, 26] },
  ];
  // Quarter-ellipse rational NURBS loop for rx=24, ry=18
  const wQ = Math.SQRT1_2;
  const ellipseSegs = [
    { kind: 'nurbs', start: [24, 0], degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[24, 0], [24, 18], [0, 18]], weights: [1, wQ, 1] },
    { kind: 'nurbs', start: [0, 18], degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 18], [-24, 18], [-24, 0]], weights: [1, wQ, 1] },
    { kind: 'nurbs', start: [-24, 0], degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[-24, 0], [-24, -18], [0, -18]], weights: [1, wQ, 1] },
    { kind: 'nurbs', start: [0, -18], degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, -18], [24, -18], [24, 0]], weights: [1, wQ, 1] },
  ];
  const rr6494 = evaluateCadPart(doc([
    { id: 'sp', kind: 'sketch', plane: xzPlane, profile: 'loop', segments: domeProf },
    { id: 'sr', kind: 'sketch', plane: xyPlane, profile: 'loop', segments: ellipseSegs },
    { id: 'rr', kind: 'rail-revolve', profile: 'sp', rail: 'sr', axis: { origin: [0, 0, 0], direction: [0, 0, 1] } },
    { id: 'sh', kind: 'shell', target: 'rr', thickness: 2, open: ['rr.side1'] },
  ]));
  const sh6494 = outputOf(rr6494, 'sh').brep;
  assert.equal(checkBrep(sh6494, { strict: true }).valid, true);
  const minZ6494 = Math.min(...sh6494.vertices.map(v => v.point[2]));
  assert.ok(Math.abs(minZ6494 - 0) <= 1e-3, `expected flush rail-revolve bottom rim z=0, got ${minZ6494}`);

  // 3. #6503: curved-crown solid + convex top fillet (r=3 > t=2) + bottom-open shell (t=2) succeeds without false WALL_TOO_THIN
  const crownLoop = [
    { kind: 'line', start: [-30, 0] },
    { kind: 'line', start: [30, 0] },
    { kind: 'nurbs', start: [30, 26], degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[30, 26], [10, 34], [-10, 34], [-30, 26]], weights: [1, 1, 1, 1] },
    { kind: 'line', start: [-30, 26] },
  ];
  const crown6503 = evaluateCadPart(doc([
    { id: 'csk', kind: 'sketch', plane: { origin: [0, -23, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'loop', segments: crownLoop },
    { id: 'crown', kind: 'extrude', sketch: 'csk', height: 46 },
    { id: 'fil', kind: 'fillet', target: 'crown', radius: 3, edges: ['crown.side1|crown.side2', 'crown.side2|crown.side3'] },
    { id: 'sh', kind: 'shell', target: 'fil', thickness: 2, open: ['crown.side0'] },
  ]));
  const sh6503 = outputOf(crown6503, 'sh').brep;
  assert.equal(checkBrep(sh6503, { strict: true }).valid, true);
  assert.ok(brepMassProperties(sh6503, 1).volume > 5000);
});
