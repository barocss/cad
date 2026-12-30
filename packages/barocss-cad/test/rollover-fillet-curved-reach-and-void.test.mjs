import test from 'node:test';
import assert from 'node:assert/strict';

import {
  brepFromPrismatic,
  prismaticFromProfile,
  booleanAnalytic,
  revolveProfile,
  transformBrep,
  checkBrep,
  brepMassProperties,
  tessellateBrep,
  analyzeFilletOverflow,
  filletEdgesResilient,
  exportStep,
  sweepSolid,
  kernelDiagnosticOf,
  BrepError,
} from '../dist/index.js';
import { createCylinderBrep } from '../dist/api/index.js';

function makeBox(x0, y0, z0, x1, y1, z1, tag = 'box') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [x0, y0] },
        { kind: 'line', start: [x1, y0] },
        { kind: 'line', start: [x1, y1] },
        { kind: 'line', start: [x0, y1] },
      ],
      from: z0,
      height: z1 - z0,
      tag,
    }),
    { id: tag },
  );
}

function makeCylinderZ(cx, cy, r, z0, z1, tag = 'cyl') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
      ],
      from: z0,
      height: z1 - z0,
      tag,
    }),
    { id: tag },
  );
}

function edgesMatching(body, predicate) {
  return body.edges
    .filter(e => e.name && predicate(e.name, e))
    .map(e => e.name);
}

test('1. Curved-planar short boss rim: finite reach, rollover detection (R=3.5), and oversize refusal (R=15)', () => {
  const plate = makeBox(-25, -25, 0, 25, 25, 10, 'plate');
  const shortBoss = makeCylinderZ(0, 0, 10, 10, 12.5, 'sboss');
  const part = booleanAnalytic(plate, shortBoss, 'union', { id: 'part' });

  const bossTopRim = edgesMatching(part, n => n.includes('sboss.top') && n.includes('sboss.side'));
  assert.ok(bossTopRim.length >= 1);

  // 1a. Small radius fits directly with finite analytic reaches (~2.5mm wall, ~10mm cap).
  const small = analyzeFilletOverflow(part, bossTopRim, 1.5);
  assert.equal(small.feasible, true);
  assert.equal(small.recommendedStrategy, 'direct');
  assert.ok(Number.isFinite(small.maxDirectRadiusMM), `expected finite maxDirectRadiusMM, got ${small.maxDirectRadiusMM}`);
  assert.ok(small.maxDirectRadiusMM > 2.4 && small.maxDirectRadiusMM < 2.6, `expected ~2.5mm reach, got ${small.maxDirectRadiusMM}`);
  for (const e of small.edges) {
    assert.ok(Number.isFinite(e.faceReachesMM[0]) && Number.isFinite(e.faceReachesMM[1]));
    assert.equal(e.overflowDetected, false);
  }

  // 1b. Medium radius (3.5mm > 2.5mm boss height, <= 10mm cap radius) detects overflow cleanly and rolls over!
  const mid = analyzeFilletOverflow(part, bossTopRim, 3.5);
  assert.equal(mid.feasible, true);
  assert.equal(mid.edges[0].overflowDetected, true);
  assert.ok(mid.edges[0].narrowFaceName?.includes('sboss.side'), `expected narrow face sboss.side, got ${mid.edges[0].narrowFaceName}`);
  assert.equal(mid.recommendedStrategy, 'cliff-rollover');

  const res = filletEdgesResilient(part, bossTopRim, 3.5, { id: 'f1_short_boss' });
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);

  // 1c. Oversize radius (15mm > both 2.5mm wall and 10mm cap radius) flags unfeasible + RADIUS_EXCEEDS_FACE!
  const huge = analyzeFilletOverflow(part, bossTopRim, 15.0);
  assert.equal(huge.feasible, false);
  assert.equal(huge.recommendedStrategy, 'unfeasible');
  assert.equal(huge.edges[0].overflowDetected, true);
  assert.ok(huge.diagnostics.some(d => d.diagnosticCode === 'RADIUS_EXCEEDS_FACE'));
});

test('2. Curved-planar through-hole rim: finite plate & bore reaches and oversize detection', () => {
  const plate = makeBox(-20, -20, 0, 20, 20, 10, 'plate');
  const hole = makeCylinderZ(0, 0, 6, -2, 12, 'hole');
  const cut = booleanAnalytic(plate, hole, 'difference', { id: 'plate_hole' });

  const topHoleEdges = edgesMatching(cut, n => n.includes('plate.top') && n.includes('hole.'));
  assert.ok(topHoleEdges.length >= 1);

  const ok = analyzeFilletOverflow(cut, topHoleEdges, 1.5);
  assert.equal(ok.feasible, true);
  assert.equal(ok.recommendedStrategy, 'direct');
  // Min reach is 10mm bore depth (plate.top clearance is 20 - 6 = 14mm)
  assert.ok(Number.isFinite(ok.maxDirectRadiusMM));
  assert.ok(ok.maxDirectRadiusMM > 9.8 && ok.maxDirectRadiusMM < 10.2, `expected ~10mm maxDirectRadiusMM, got ${ok.maxDirectRadiusMM}`);
  assert.equal(ok.edges[0].overflowDetected, false);

  const tooBig = analyzeFilletOverflow(cut, topHoleEdges, 25.0);
  assert.equal(tooBig.feasible, false);
  assert.equal(tooBig.recommendedStrategy, 'unfeasible');
  assert.equal(tooBig.edges[0].overflowDetected, true);
  assert.ok(tooBig.diagnostics.some(d => d.diagnosticCode === 'RADIUS_EXCEEDS_FACE'));
});

test('3. Curved-curved T-pipe seam: finite analytic reach & oversize detection', () => {
  const mainPipe = makeCylinderZ(0, 0, 10, -25, 25, 'main');
  const rawBranch = makeCylinderZ(0, 0, 6, 0, 25, 'branch');
  const branch = transformBrep(rawBranch, {
    matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    offset: [0, 0, 0],
  });
  const tee = booleanAnalytic(mainPipe, branch, 'union', { id: 'tee' });
  const seamEdges = edgesMatching(tee, n => n.includes('main.side') && n.includes('branch.side'));
  assert.ok(seamEdges.length >= 1);

  const small = analyzeFilletOverflow(tee, seamEdges, 1.5);
  assert.equal(small.feasible, true);
  assert.ok(Number.isFinite(small.maxDirectRadiusMM), `expected finite maxDirectRadiusMM on T-pipe, got ${small.maxDirectRadiusMM}`);
  assert.ok(small.maxDirectRadiusMM > 1.5 && small.maxDirectRadiusMM < 35, `expected bounded T-pipe maxDirectRadiusMM, got ${small.maxDirectRadiusMM}`);
  for (const e of small.edges) {
    assert.ok(Number.isFinite(e.faceReachesMM[0]) && Number.isFinite(e.faceReachesMM[1]));
    assert.equal(e.overflowDetected, false);
  }

  const oversize = analyzeFilletOverflow(tee, seamEdges, 40.0);
  assert.equal(oversize.feasible, false);
  assert.equal(oversize.recommendedStrategy, 'unfeasible');
  assert.ok(oversize.edges.every(e => e.overflowDetected));
  assert.ok(oversize.diagnostics.some(d => d.diagnosticCode === 'RADIUS_EXCEEDS_FACE'));
});

test('4. Conical frustum (surface of revolution) seam: finite reach & oversize detection', () => {
  const frustum = revolveProfile({
    id: 'cone',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [12, 0] },
      { kind: 'line', start: [6, 8] },
      { kind: 'line', start: [0, 8] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });

  const topRim = edgesMatching(frustum, n => n.includes('cone.side1') && n.includes('cone.side2'));
  assert.ok(topRim.length >= 1, `expected cone top rim edge, got ${frustum.edges.map(e => e.name).join(', ')}`);

  const small = analyzeFilletOverflow(frustum, topRim, 1.0);
  assert.equal(small.feasible, true);
  assert.ok(Number.isFinite(small.maxDirectRadiusMM));
  // Top cap radius is 6mm and interior dihedral is 126.87 deg (tan(half) = 2.0) -> exact maxDirectRadiusMM = 12.0mm!
  assert.ok(Math.abs(small.edges[0].minReachMM - 6.0) < 0.05, `expected ~6mm cap reach, got ${small.edges[0].minReachMM}`);
  assert.ok(Math.abs(small.maxDirectRadiusMM - 12.0) < 0.05, `expected ~12mm maxDirectRadiusMM, got ${small.maxDirectRadiusMM}`);
  assert.equal(small.edges[0].overflowDetected, false);

  const huge = analyzeFilletOverflow(frustum, topRim, 15.0);
  assert.equal(huge.feasible, false);
  assert.equal(huge.recommendedStrategy, 'unfeasible');
  assert.equal(huge.edges[0].overflowDetected, true);
  assert.ok(huge.diagnostics.some(d => d.diagnosticCode === 'RADIUS_EXCEEDS_FACE'));
});

test('5. Multi-shell hollow solid with enclosed inner void shell fillets cleanly with exact analytic volume', () => {
  const outer = makeBox(0, 0, 0, 40, 30, 20, 'outer');
  const inner = makeBox(10, 8, 5, 30, 22, 15, 'inner');
  const hollow = booleanAnalytic(outer, inner, 'difference', { id: 'hollow' });

  assert.equal(hollow.bodies.length, 1);
  assert.equal(hollow.shells.length, 2, 'hollow solid must have 1 outer shell + 1 closed inner void shell');
  assert.ok(hollow.shells.every(s => s.closed));
  const expectedBefore = 40 * 30 * 20 - 20 * 14 * 10; // 21,200 mm^3

  const res = filletEdgesResilient(hollow, ['outer.side0|outer.top'], 2.0, { id: 'f_hollow' });
  assert.equal(res.strategy, 'direct');
  assert.equal(res.brep.bodies.length, 1);
  assert.equal(res.brep.shells.length, 2, 'inner void shell must be preserved after resilient fillet');
  assert.ok(res.brep.shells.every(s => s.closed));

  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `strict checkBrep failed on hollow solid: ${chk.issues.join('; ')}`);

  const expectedAfter = expectedBefore - 40 * (2 * 2 - (Math.PI * 2 * 2) / 4);
  const volAfter = brepMassProperties(res.brep, 1).volume;
  assert.ok(
    Math.abs(volAfter - expectedAfter) < 1e-4,
    `expected analytical hollow volume ${expectedAfter.toFixed(6)}, got ${volAfter.toFixed(6)}`,
  );

  // Verify open (unclosed) shell still throws CAPABILITY cleanly
  const openShellBrep = {
    ...hollow,
    shells: hollow.shells.map((s, idx) => (idx === 1 ? { ...s, closed: false } : s)),
  };
  assert.throws(
    () => filletEdgesResilient(openShellBrep, ['outer.side0|outer.top'], 2.0),
    err => err instanceof BrepError && /CAPABILITY/.test(err.message),
  );
});

test('#5036: oversized fillet (r > hole r) on curved cylinder-cylinder intersection fails fast with RADIUS_EXCEEDS_CURVATURE (seed 3885)', () => {
  let body = revolveProfile({
    id: 'rv',
    profile: [
      { kind: 'line', start: [11.379616441670805, 0], end: [27.384568160865456, 0] },
      { kind: 'line', start: [27.384568160865456, 0], end: [25.384568160865456, 24.4760899618268] },
      { kind: 'line', start: [25.384568160865456, 24.4760899618268], end: [11.379616441670805, 24.4760899618268] },
      { kind: 'line', start: [11.379616441670805, 24.4760899618268], end: [11.379616441670805, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 309,
  });
  for (let p = 0; p < 4; p++) {
    const a = (p * 2 * Math.PI) / 4;
    body = booleanAnalytic(
      body,
      createCylinderBrep(1.5447333441115916, 40, { id: `cp0_${p}`, center: [11.572969735600054 * Math.cos(a), 11.572969735600054 * Math.sin(a), -4] }),
      'difference',
      { id: `cpc0_${p}` },
    );
  }
  assert.equal(checkBrep(body, { strict: true }).valid, true);
  const targetEdges = body.edges.filter(ed => ed.name && ed.name.includes('cp0_0') && ed.name.includes('rv.side3'));
  assert.ok(targetEdges.length >= 1, '#5036 target edge on cp0_0|rv.side3 must exist');
  const t0 = Date.now();
  for (const targetEdge of targetEdges) {
    assert.throws(
      () => filletEdgesResilient(body, [targetEdge.name], 1.9112712342757732, { id: 'f1' }),
      err => err instanceof BrepError && err.code === 'INPUT' && /RADIUS_EXCEEDS_CURVATURE/.test(err.message),
    );
  }
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 5000, `#5036 refusal must be fast (< 5000 ms), took ${elapsedMs} ms`);
});

test('#5042: clipTool deduplicates wrapped seam angles (0 and 2*pi) on tilted cylinder cut through 360° revolve (seed 7201)', () => {
  const body0 = revolveProfile({
    id: 'rv_7201',
    profile: [
      { kind: 'line', start: [10, 0], end: [24, 0] },
      { kind: 'line', start: [24, 0], end: [24, 21] },
      { kind: 'line', start: [10, 21], end: [10, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const rx = -0.2841865686699748, c = Math.cos(rx), s = Math.sin(rx);
  let tool = createCylinderBrep(2.2, 44, { id: 't0', center: [0, 0, -22] });
  tool = transformBrep(tool, { matrix: [1, 0, 0, 0, c, -s, 0, s, c], offset: [6.3, 8.1, 4] }, '_tr');
  const body1 = booleanAnalytic(body0, tool, 'difference', { id: 'b0' });
  const edge = body1.edges.find(
    ed => ed.name && ed.name.includes('rv_7201.side0') && ed.name.includes('t0_') && !ed.name.includes('#'),
  ) ?? body1.edges.find(ed => ed.name && ed.name.includes('rv_7201.side0') && ed.name.includes('t0_'));
  assert.ok(edge, 'target edge between t0 cylinder and rv_7201.side0 must exist');
  const res = filletEdgesResilient(body1, [edge.name], 0.5, { id: 'fi1' });
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `#5042 strict checkBrep failed: ${chk.issues.join('; ')}`);
  const volMp = brepMassProperties(res.brep, 1).volume;
  const fine = tessellateBrep(res.brep, { segmentsPerQuarter: 16 });
  let volFine = 0;
  for (let t = 0; t < fine.indices.length; t += 3) {
    const a = fine.indices[t] * 3, b = fine.indices[t + 1] * 3, d = fine.indices[t + 2] * 3;
    const P = fine.positions;
    volFine += (P[a] * (P[b + 1] * P[d + 2] - P[b + 2] * P[d + 1]) + P[a + 1] * (P[b + 2] * P[d] - P[b] * P[d + 2]) + P[a + 2] * (P[b] * P[d + 1] - P[b + 1] * P[d])) / 6;
  }
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5042 volume parity: ${volMp} vs ${volFine}`);
});

function fineTessellatedVolume(brep) {
  const fine = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  let volFine = 0;
  for (let t = 0; t < fine.indices.length; t += 3) {
    const a = fine.indices[t] * 3, b = fine.indices[t + 1] * 3, d = fine.indices[t + 2] * 3;
    const P = fine.positions;
    volFine += (P[a] * (P[b + 1] * P[d + 2] - P[b + 2] * P[d + 1])
      + P[a + 1] * (P[b + 2] * P[d] - P[b] * P[d + 2])
      + P[a + 2] * (P[b] * P[d + 1] - P[b + 1] * P[d])) / 6;
  }
  return volFine;
}

function rotZ(brep, angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return transformBrep(brep, { matrix: [c, -s, 0, s, c, 0, 0, 0, 1], offset: [0, 0, 0] });
}

test('#5053: rolling-ball fillet on sphere with 3 cylinder holes unfolds acute apex spine & preserves consistent tube orientation (seed 11047)', () => {
  const rSphere = 11.64620349695906;
  let body = revolveProfile({
    id: 's11047_p',
    profile: [
      { kind: 'arc', start: [0, -rSphere], end: [0, rSphere], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, rSphere], end: [0, -rSphere] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const hCyl = 39.01035449281335;
  const tool = createCylinderBrep(1.659241737984121, hCyl, {
    id: 's11047_cp0',
    center: [5.773109683999792, 0, -hCyl / 2],
  });
  for (let k = 0; k < 3; k++) {
    body = booleanAnalytic(body, rotZ(tool, (k / 3) * Math.PI * 2), 'difference');
  }
  assert.equal(checkBrep(body, { strict: true }).valid, true);

  const edgeName = body.edges[0].name;
  const res = filletEdgesResilient(body, [edgeName], 1.535893845651299, { id: 'f_5053' });
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `#5053 strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(res.brep.bodies.length, 1);

  const volMp = brepMassProperties(res.brep, 1).volume;
  const volFine = fineTessellatedVolume(res.brep);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5053 volume parity: ${volMp} vs ${volFine}`);
});

test('#5054: fillet on cylinder rim grazing 4 hole lips (exact + rotated-seam) seeds grazing SSI and produces valid manifold solid (seed 11650)', () => {
  const hMain = 19.24954004958272;
  const hTool = 33.47945799306035;
  const rFillet = 1.5403987361118197;

  // 1. Exact seed 11650 repro (fillet torus grazes hole lip by 1.25e-4 mm radially, 5.07e-9 mm vertically)
  let body = createCylinderBrep(10.456246844725683, hMain, { id: 's11650_p', center: [0, 0, -hMain / 2] });
  const tool = createCylinderBrep(2.9398546067997815, hTool, {
    id: 's11650_cp0',
    center: [5.976118553429842, 0, -hTool / 2],
  });
  for (let k = 0; k < 4; k++) {
    body = booleanAnalytic(body, rotZ(tool, (k / 4) * Math.PI * 2), 'difference');
  }
  assert.equal(checkBrep(body, { strict: true }).valid, true);

  const res = filletEdgesResilient(body, [body.edges[0].name], rFillet, { id: 'f_5054' });
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `#5054 strict checkBrep failed: ${chk.issues.join('; ')}`);
  const volMp = brepMassProperties(res.brep, 1).volume;
  const volFine = fineTessellatedVolume(res.brep);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5054 volume parity: ${volMp} vs ${volFine}`);

  // 2. Adversarial rotated-seam variant: rotate each hole 37° about its own axis so no seam vertex sits at the grazing point
  let bodyRot = createCylinderBrep(10.456246844725683, hMain, { id: 's11650_rot_p', center: [0, 0, -hMain / 2] });
  const holeOrigin = rotZ(createCylinderBrep(2.9398546067997815, hTool, { id: 's11650_rot_cp0', center: [0, 0, -hTool / 2] }), (37 * Math.PI) / 180);
  const holeShifted = transformBrep(holeOrigin, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [5.976118553429842, 0, 0] });
  for (let k = 0; k < 4; k++) {
    bodyRot = booleanAnalytic(bodyRot, rotZ(holeShifted, (k / 4) * Math.PI * 2), 'difference');
  }
  const resRot = filletEdgesResilient(bodyRot, [bodyRot.edges[0].name], rFillet, { id: 'f_5054_rot' });
  const chkRot = checkBrep(resRot.brep, { strict: true });
  assert.equal(chkRot.valid, true, `#5054 rotated-seam strict checkBrep failed: ${chkRot.issues.join('; ')}`);
  const volMpRot = brepMassProperties(resRot.brep, 1).volume;
  const volFineRot = fineTessellatedVolume(resRot.brep);
  assert.ok(volMpRot > 0 && Math.abs(volMpRot - volFineRot) / volMpRot < 1e-2, `#5054 rotated-seam volume parity: ${volMpRot} vs ${volFineRot}`);
});

test('#5152: straight planar pocket, boss, and pocket-in-pocket closed loops emit compact analytic cylinders + tori (0 non-analytic faces) across r=0.25..1.0', () => {
  const straightVol = r => (1 - Math.PI / 4) * r * r;
  const cornerVol = r => (Math.PI / 2) * r ** 3 * (5 / 6 - Math.PI / 4);

  // 1. Rectangular pocket top loop (convex, pole on corners[4], perimeter 68 mm)
  const pk = booleanAnalytic(
    makeBox(-60, -30, -10, 60, 30, 10, 'blk'),
    makeBox(-50, -12, -1, -40, 12, 13, 'pk0'),
    'difference',
    { id: 'blk' },
  );
  const pkVol0 = brepMassProperties(pk, 1).volume;
  const pkEdges = pk.edges.filter(e => e.name?.startsWith('blk.top|pk0')).map(e => e.name);
  assert.equal(pkEdges.length, 4);

  for (const rad of [0.25, 0.5, 1.0]) {
    const res = filletEdgesResilient(pk, pkEdges, rad, { id: 'pk_f' });
    assert.equal(res.check.valid, true, `pocket r=${rad} strict checkBrep failed`);
    const filletFaces = res.brep.faces.filter(f => f.name?.startsWith('pk_f.'));
    const nonAnalytic = res.brep.faces.filter(f => !f.analytic).length;
    assert.equal(filletFaces.length, 8, `pocket r=${rad} should emit 4 cylinders + 4 tori`);
    assert.equal(nonAnalytic, 0, `pocket r=${rad} should emit 0 non-analytic faces`);
    assert.equal(filletFaces.filter(f => f.analytic?.kind === 'cylinder').length, 4);
    assert.equal(filletFaces.filter(f => f.analytic?.kind === 'torus').length, 4);

    const exactRemoved = straightVol(rad) * 68 + 4 * cornerVol(rad);
    const gotRemoved = pkVol0 - brepMassProperties(res.brep, 1).volume;
    assert.ok(Math.abs(gotRemoved / exactRemoved - 1) < 1e-7, `pocket r=${rad} volume: ${gotRemoved} vs ${exactRemoved}`);

    if (rad === 0.5) {
      const stepBytes = Buffer.byteLength(exportStep(res.brep, { schema: 'AP242', name: 'pk1' }), 'utf8');
      const tris = Math.floor(tessellateBrep(res.brep).indices.length / 3);
      assert.ok(stepBytes < 100_000, `STEP AP242 size ${stepBytes} exceeds 100 KB`);
      assert.ok(tris < 3_000, `triangle count ${tris} exceeds 3000`);
    }
  }

  // 2. Rectangular boss base loop (concave, pole on corners[0], perimeter 88 mm)
  const boss = booleanAnalytic(
    makeBox(-30, -30, -5, 30, 30, 5, 'pl'),
    makeBox(-10, -12, 5, 10, 12, 15, 'bs'),
    'union',
    { id: 'u' },
  );
  const bossVol0 = brepMassProperties(boss, 1).volume;
  const bossEdges = boss.edges.filter(e => e.name?.includes('pl.top') && e.name?.includes('bs.side')).map(e => e.name);
  assert.equal(bossEdges.length, 4);
  for (const rad of [0.25, 0.5]) {
    const res = filletEdgesResilient(boss, bossEdges, rad, { id: 'bs_f' });
    assert.equal(res.check.valid, true, `boss r=${rad} strict checkBrep failed`);
    assert.equal(res.brep.faces.filter(f => !f.analytic).length, 0, `boss r=${rad} should emit 0 non-analytic faces`);
    const exactAdded = straightVol(rad) * 88 + 4 * cornerVol(rad);
    const gotAdded = brepMassProperties(res.brep, 1).volume - bossVol0;
    assert.ok(Math.abs(gotAdded / exactAdded - 1) < 1e-7, `boss r=${rad} volume: ${gotAdded} vs ${exactAdded}`);
  }

  // 3. Pocket-in-pocket inner rim (convex, r=0.25 and r=0.5)
  let pip = booleanAnalytic(makeBox(-40, -30, -10, 40, 30, 10, 'blk'), makeBox(-20, -15, 3, 20, 15, 11, 'p1'), 'difference', { id: 'd1' });
  pip = booleanAnalytic(pip, makeBox(-8, -6, -5, 8, 6, 5, 'p2'), 'difference', { id: 'd2' });
  const pipEdges = pip.edges.filter(e => e.name?.includes('p1.bottom') && e.name?.includes('p2.side')).map(e => e.name);
  assert.equal(pipEdges.length, 4);
  for (const rad of [0.25, 0.5]) {
    const res = filletEdgesResilient(pip, pipEdges, rad, { id: 'pip_f' });
    assert.equal(res.check.valid, true, `pocket-in-pocket r=${rad} strict checkBrep failed`);
    assert.equal(res.brep.faces.filter(f => !f.analytic).length, 0, `pocket-in-pocket r=${rad} should emit 0 non-analytic faces`);
  }
});

test('#5153: filletEdgesResilient on faceted sweepSolid booleaned with box never throws uncaught TOPOLOGY open-edge error', () => {
  const r = 3, len = 24, bend = 8;
  const outer = Array.from({ length: 10 }, (_, k) => {
    const a = (k / 10) * Math.PI * 2;
    return [Math.cos(a) * r, Math.sin(a) * r];
  });
  const path = {
    kind: 'curve', id: 'p', degree: 2, knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 0, 0], [len * 0.5, bend, 0], [len, 0, bend * 0.5]],
    weights: [1, 1, 1],
  };
  const sw = sweepSolid({ id: 'sw', outer, path, samples: 16 });
  const bx = makeBox(-4, -5, -1, 6, 5, 11, 'bx');

  for (const op of ['difference', 'union']) {
    const boolRes = booleanAnalytic(sw, bx, op, { id: 'ch' });
    assert.equal(checkBrep(boolRes, { strict: true }).valid, true, `${op} boolean should be strict-valid`);
    const edNames = boolRes.edges.filter(e => e.name).slice(0, 2).map(e => e.name);
    let outcome = null;
    try {
      const res = filletEdgesResilient(boolRes, edNames, 0.3, { id: `f5153_${op}` });
      assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
      outcome = 'valid';
    } catch (err) {
      assert.ok(err instanceof BrepError, `${op}: expected BrepError, got ${err}`);
      assert.notEqual(err.code, 'TOPOLOGY', `${op}: must not throw uncaught TOPOLOGY crash (${err.message})`);
      assert.equal(err.code, 'GEOMETRY', `${op}: expected typed GEOMETRY refusal, got ${err.code}`);
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'FILLET_TOPOLOGY_REFUSED');
      outcome = 'refused';
    }
    assert.ok(outcome === 'valid' || outcome === 'refused');
  }
});
