import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeGcsDofNullspace,
  blendSurfaceSheet,
  booleanAnalytic,
  brepEnclosingBounds,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  directMoveFaces,
  dxfToSketchCurves,
  evaluateCadPart,
  faceGeometry,
  generalShell,
  lineCurve,
  mergeBreps,
  prismaticFromProfile,
  revolveProfile,
  revolveSurfaceSheet,
  sewBreps,
  sewSolid,
  solveGcs2D,
  surfacePatch,
  transformBrep,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

test('#4364 [P0]: generalShell on 360-deg revolveProfile sphere preserves both hemispheres and exact 100% volume', () => {
  const sphere = revolveProfile({
    id: 'sph',
    profile: [
      { kind: 'line', start: [0, 10] },
      { kind: 'arc', start: [0, -10], center: [0, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });

  for (const t of [1, 2, 3]) {
    const shelled = generalShell(sphere, t, new Set(), `sh_sph_${t}`, 'sharp');
    assert.equal(checkBrep(shelled, { strict: true }).valid, true);
    const vol = brepMassProperties(shelled, 1).volume;
    const expected = (4 / 3) * Math.PI * (10 ** 3 - (10 - t) ** 3);
    assert.ok(Math.abs(vol - expected) / expected < 1e-4, `t=${t}: vol=${vol} vs expected=${expected}`);
    const bbox = brepEnclosingBounds(shelled);
    assert.ok(bbox.min[2] < -9.5 && bbox.max[2] > 9.5, `t=${t}: lost hemisphere bbox=${JSON.stringify(bbox)}`);
  }
});

test('#4377 [P0]: chamfered box followed by uniform scale preserves strict B-Rep validity without sub-picometer micro-edges', () => {
  for (const factor of [1.2, 1.3, 1.389602, 1.5]) {
    const p = part('t')
      .box({ w: 25, d: 18, h: 8 })
      .chamfer(b => b.faces().facing('+z').edges().straight(), { distance: 1.990231344057247 })
      .scale({ factor });
    const brep = evaluateCadPart(p.doc).outputs[0].brep;
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `factor=${factor} failed strict check: ${chk.issues.join('; ')}`);
  }
});

test('#4313 [P0]: repeated coplanar thin-layer subtractions produce clean 6-face strict-valid box without 1e-15 sliver faces', () => {
  const p = part('b')
    .box({ w: 20, d: 20, h: 10 })
    .subtract(q => q.box({ w: 20, d: 20, h: 0.001, z: 9.999 }))
    .subtract(q => q.box({ w: 20, d: 20, h: 0.001, z: 9.998 }));
  const brep = evaluateCadPart(p.doc).outputs[0].brep;
  assert.equal(brep.faces.length, 6, `expected 6 faces, got ${brep.faces.length}`);
  assert.equal(checkBrep(brep, { strict: true }).valid, true);

  // Also test 10 repeated 0.01 mm top cuts (previously failed from cut #5 onward at z=9.95)
  let p10 = part('b10').box({ w: 20, d: 20, h: 10 });
  for (let k = 1; k <= 10; k++) {
    const z0 = 10 - k * 0.01;
    p10 = p10.subtract(q => q.box({ w: 20, d: 20, h: 0.01, z: z0 }));
  }
  const b10 = evaluateCadPart(p10.doc).outputs[0].brep;
  assert.equal(b10.faces.length, 6, `expected 6 faces after 10 cuts, got ${b10.faces.length}`);
  assert.equal(checkBrep(b10, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(b10, 1).volume - 20 * 20 * 9.9) < 1e-3);
});

test('#4366 [P1]: generalShell supports multi-lump mergeBreps solids without internal TypeError', () => {
  const makeBox = (dx, dy, dz, tag) => brepFromPrismatic(prismaticFromProfile({
    outer: [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [dx, 0] }, { kind: 'line', start: [dx, dy] }, { kind: 'line', start: [0, dy] }],
    from: 0, height: dz, tag,
  }), { id: tag });

  const b1 = makeBox(20, 20, 20, 'b1');
  const b2 = transformBrep(makeBox(10, 10, 10, 'b2'), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [50, 0, 0] });
  const twoLumps = mergeBreps([b1, b2], { family: 'test', id: 'two_lumps' });

  const shOpen = generalShell(twoLumps, 2, new Set(['b1.top']), 'sh_ml_open', 'sharp');
  assert.equal(shOpen.bodies.length, 2);
  assert.equal(checkBrep(shOpen, { strict: true }).valid, true);
  const expectedVol = (20 ** 3 - 16 * 16 * 18) + (10 ** 3 - 6 ** 3);
  assert.ok(Math.abs(brepMassProperties(shOpen, 1).volume - expectedVol) < 1e-2);

  const shClosed = generalShell(twoLumps, 2, new Set(), 'sh_ml_closed', 'sharp');
  assert.equal(shClosed.bodies.length, 2);
  assert.equal(checkBrep(shClosed, { strict: true }).valid, true);
});

test('#4378 [P1]: analyzeGcsDofNullspace includes implicit arc endpoint-radius constraints matching solveGcs2D', () => {
  const sk = {
    points: [
      { id: 'c', x: 0, y: 0, fixed: true },
      { id: 's', x: 10, y: 0, fixed: true },
      { id: 'e', x: 7, y: 7 },
      { id: 'h0', x: -20, y: 6, fixed: true },
      { id: 'h1', x: 20, y: 6, fixed: true },
    ],
    lines: [{ id: 'sec', startPointId: 'h0', endPointId: 'h1' }],
    arcs: [{ id: 'A0', centerPointId: 'c', startPointId: 's', endPointId: 'e', radius: 10, fixedRadius: true }],
    constraints: [{ id: 'pol', kind: 'point-on-line', pointId: 'e', lineId: 'sec' }],
  };
  const solved = solveGcs2D(sk);
  assert.equal(solved.dof, 0);
  const report = analyzeGcsDofNullspace(sk);
  assert.equal(report.dof, 0, `expected dof=0, got ${report.dof}`);
  assert.deepEqual(report.trueUnderConstrainedPointIds, []);
});

test('#4379 [P1]: blendSurfaceSheet preserves 2-semicircle topology on 360-deg revolved sheets so sewBreps succeeds', () => {
  const cylS = revolveSurfaceSheet({
    curves: [lineCurve('l1', [12, 0, 0], [12, 0, 15])],
    axisOrigin: [0, 0, 0], axisDirection: [0, 0, 1], angle: 360, id: 'cyl',
  }).brep;
  const coneS = revolveSurfaceSheet({
    curves: [lineCurve('l2', [18, 0, 28], [24, 0, 45])],
    axisOrigin: [0, 0, 0], axisDirection: [0, 0, 1], angle: 360, id: 'cone',
  }).brep;
  const edgesAtZ = (b, z) => b.edges.filter(e => {
    const p = e.curve.controlPoints[0];
    return Math.abs(p[2] - z) < 1e-4 && e.curve.controlPoints.every(cp => Math.abs(cp[2] - z) < 1e-4);
  }).map(e => e.id);

  const topCyl = edgesAtZ(cylS, 15);
  const botCone = edgesAtZ(coneS, 28);
  const blend = blendSurfaceSheet({
    id: 'bl',
    sideA: { brep: cylS, edges: topCyl },
    sideB: { brep: coneS, edges: botCone },
    continuityA: 'G1',
    continuityB: 'G1',
  }).brep;
  assert.ok(blend.faces.length >= 2, `expected >= 2 blend faces, got ${blend.faces.length}`);

  const botCap = surfacePatch({ id: 'botCap', curves: edgesAtZ(cylS, 0).map(eid => cylS.edges.find(e => e.id === eid).curve) }).brep;
  const topCap = surfacePatch({ id: 'topCap', curves: edgesAtZ(coneS, 45).map(eid => coneS.edges.find(e => e.id === eid).curve) }).brep;
  const sewn = sewBreps({ id: 'vase', breps: [cylS, blend, coneS, botCap, topCap], tolerance: 0.05 });
  assert.equal(checkBrep(sewn, { strict: true }).valid, true);
});

test('#4381 [P1]: sewSolid records observed gap tolerance instead of 0.025mm search tolerance on 0-gap patches', () => {
  const dome = (z0, dz, id) => ({
    kind: 'surface', id, degreeU: 3, degreeV: 3,
    knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: Array.from({ length: 4 }, (_, i) =>
      Array.from({ length: 4 }, (_, j) => [
        -10 + (20 * i) / 3,
        -10 + (20 * j) / 3,
        z0 + ((i === 1 || i === 2) && (j === 1 || j === 2) ? dz : 0),
      ])),
    weights: Array.from({ length: 4 }, () => [1, 1, 1, 1]),
  });
  const q = (a, b, c, d, id) => ({
    kind: 'surface', id, degreeU: 1, degreeV: 1,
    knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1],
    controlPoints: [[a, c], [b, d]], weights: [[1, 1], [1, 1]],
  });

  const solid = sewSolid({
    id: 'domed_box',
    surfaces: [
      dome(15, 6, 'top'), dome(0, -4, 'bot'),
      q([-10, -10, 0], [-10, 10, 0], [-10, -10, 15], [-10, 10, 15], 's1'),
      q([10, -10, 0], [10, 10, 0], [10, -10, 15], [10, 10, 15], 's2'),
      q([-10, -10, 0], [10, -10, 0], [-10, -10, 15], [10, -10, 15], 's3'),
      q([-10, 10, 0], [10, 10, 0], [-10, 10, 15], [10, 10, 15], 's4'),
    ],
  });
  const chk = checkBrep(solid, { strict: true });
  assert.equal(chk.valid, true, `strict check failed: ${chk.issues.join('; ')}`);
  assert.ok(solid.edges.every(e => e.tolerance <= 1e-4), 'expected tight edge tolerance on 0-gap solid');
});

test('#4369 [P1]: dxfToSketchCurves preserves independent (scaleX, scaleY) for X-mirror and Y-mirror INSERT blocks', () => {
  const mkDxf = (sx, sy) => [
    '0', 'SECTION', '2', 'BLOCKS',
    '0', 'BLOCK', '8', '0', '2', 'B1', '70', '0', '10', '0', '20', '0', '30', '0',
    '0', 'LINE', '8', '0', '10', '2', '20', '5', '11', '10', '21', '8',
    '0', 'ARC', '8', '0', '10', '5', '20', '0', '40', '5', '50', '0', '51', '90',
    '0', 'ENDBLK',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'INSERT', '8', '0', '2', 'B1', '10', '0', '20', '0', '30', '0', '41', String(sx), '42', String(sy), '50', '0',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');

  // X-mirror: (x, y) -> (-x, y)
  const xm = dxfToSketchCurves(mkDxf(-1, 1));
  const xLine = xm.curves.find(c => c.kind === 'line');
  assert.ok(Math.abs(xLine.start[0] - (-2)) < 1e-6 && Math.abs(xLine.start[1] - 5) < 1e-6);
  assert.ok(Math.abs(xLine.end[0] - (-10)) < 1e-6 && Math.abs(xLine.end[1] - 8) < 1e-6);
  const xArc = xm.curves.find(c => c.kind === 'arc');
  assert.ok(Math.abs(xArc.center[0] - (-5)) < 1e-6 && Math.abs(xArc.center[1] - 0) < 1e-6);
  assert.ok(Math.abs(xArc.startAngle - 90) < 1e-6 && Math.abs(xArc.endAngle - 180) < 1e-6);

  // Y-mirror: (x, y) -> (x, -y)
  const ym = dxfToSketchCurves(mkDxf(1, -1));
  const yLine = ym.curves.find(c => c.kind === 'line');
  assert.ok(Math.abs(yLine.start[0] - 2) < 1e-6 && Math.abs(yLine.start[1] - (-5)) < 1e-6);
  assert.ok(Math.abs(yLine.end[0] - 10) < 1e-6 && Math.abs(yLine.end[1] - (-8)) < 1e-6);
  const yArc = ym.curves.find(c => c.kind === 'arc');
  assert.ok(Math.abs(yArc.center[0] - 5) < 1e-6 && Math.abs(yArc.center[1] - 0) < 1e-6);
  assert.ok(Math.abs(yArc.startAngle - 270) < 1e-6 && Math.abs(yArc.endAngle - 0) < 1e-6);
});

test('#4365 [P1]: directMoveFaces refuses blind pocket offset breaking through or contacting opposite outer wall', () => {
  const makeBox = (dx, dy, dz, tag) => brepFromPrismatic(prismaticFromProfile({
    outer: [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [dx, 0] }, { kind: 'line', start: [dx, dy] }, { kind: 'line', start: [0, dy] }],
    from: 0, height: dz, tag,
  }), { id: tag });

  const stock = makeBox(40, 40, 20, 'st');
  const pocket = transformBrep(makeBox(12, 12, 10, 'pk'), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [14, 14, 15] });
  const plate = booleanAnalytic(stock, pocket, 'difference');
  const pocketBottom = plate.faces.find(f => {
    const g = faceGeometry(f);
    return g.kind === 'plane' && Math.abs(g.o[2] - 15) < 1e-3 && g.n[2] > 0.9;
  });
  assert.ok(pocketBottom);

  // Valid shallow deeper offset (-5mm -> z=10) still succeeds
  const validMove = directMoveFaces(plate, { mode: 'offset', faces: [pocketBottom.name], distanceMM: -5 });
  assert.equal(checkBrep(validMove.brep, { strict: true }).valid, true);

  // Coplanar contact with bottom face (-15mm -> z=0) MUST refuse with TRANSFORM_FACE_INVALID
  assert.throws(
    () => directMoveFaces(plate, { mode: 'offset', faces: [pocketBottom.name], distanceMM: -15 }),
    err => /TRANSFORM_FACE_INVALID/.test(err?.message ?? ''),
  );

  // Breakthrough past bottom face (-18mm -> z=-3) MUST refuse with TRANSFORM_FACE_INVALID
  assert.throws(
    () => directMoveFaces(plate, { mode: 'offset', faces: [pocketBottom.name], distanceMM: -18 }),
    err => /TRANSFORM_FACE_INVALID/.test(err?.message ?? ''),
  );
});
