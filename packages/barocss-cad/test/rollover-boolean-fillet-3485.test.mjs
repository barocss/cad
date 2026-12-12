import test from 'node:test';
import assert from 'node:assert/strict';

import {
  brepFromPrismatic,
  prismaticFromProfile,
  booleanAnalytic,
  revolveProfile,
  transformBrep,
  finishBrepEdges,
  buildDomeOnFace,
  checkBrep,
  brepMassProperties,
  healPostBooleanFilletChains,
  analyzeFilletOverflow,
  filletEdgesResilient,
  kernelDiagnosticOf,
  BrepError,
} from '../dist/index.js';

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

function makeSteppedBlock(stepWidth = 4, stepHeight = 3, baseW = 40, baseD = 30, baseH = 12) {
  const base = makeBox(0, 0, 0, baseW, baseD, baseH, 'base');
  const riser = makeBox(0, 0, baseH, stepWidth, baseD, baseH + stepHeight, 'riser');
  return booleanAnalytic(base, riser, 'union', { id: 'stepped' });
}

function makeLProfileBlock(tag = 'lblock', wallT = 4, height = 20, width = 30, depth = 25) {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [width, 0] },
        { kind: 'line', start: [width, wallT] },
        { kind: 'line', start: [wallT, wallT] },
        { kind: 'line', start: [wallT, height] },
        { kind: 'line', start: [0, height] },
      ],
      from: 0,
      height: depth,
      tag,
    }),
    { id: tag },
  );
}

function assertWatertightSolid(brep, label) {
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `${label}: strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(brep.bodies.length, 1, `${label}: expected single solid body`);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(Number.isFinite(vol) && vol > 0, `${label}: expected finite positive volume, got ${vol}`);
  return vol;
}

function edgesMatching(body, predicate) {
  return body.edges
    .filter(e => e.name && predicate(e.name, e))
    .map(e => e.name);
}

// ============================================================================
// PILLAR 1: Post-Boolean Intersection-Edge Healing & Seam Classification
// ============================================================================

test('01. Post-boolean through-hole circular rim: heal + curved-planar seam fillet', () => {
  const plate = makeBox(-20, -20, 0, 20, 20, 10, 'plate');
  const hole = makeCylinderZ(0, 0, 6, -2, 12, 'hole');
  const cut = booleanAnalytic(plate, hole, 'difference', { id: 'plate_hole' });

  const topHoleEdges = edgesMatching(cut, n => n.includes('plate.top') && n.includes('hole.'));
  assert.ok(topHoleEdges.length >= 1, 'should find top hole rim edges');

  const heal = healPostBooleanFilletChains(cut, [topHoleEdges[0]]);
  assert.ok(heal.resolvedEdgeNames.length >= 1);
  assert.equal(heal.chains[0].seamKind, 'curved-planar');

  const res = filletEdgesResilient(cut, topHoleEdges, 1.5, { id: 'f01' });
  const vol = assertWatertightSolid(res.brep, '01 through-hole rim');
  assert.ok(vol < res.volumeBeforeMM3, 'convex hole rim fillet removes material');
});

test('02. Post-boolean boss-on-plate concave foot rim fillet', () => {
  const plate = makeBox(-25, -25, 0, 25, 25, 8, 'plate');
  const boss = makeCylinderZ(0, 0, 8, 8, 22, 'boss');
  const united = booleanAnalytic(plate, boss, 'union', { id: 'plate_boss' });

  const footEdges = edgesMatching(united, n => n.includes('plate.top') && n.includes('boss.'));
  assert.ok(footEdges.length >= 1);

  const res = filletEdgesResilient(united, footEdges, 2.0, { id: 'f02' });
  const vol = assertWatertightSolid(res.brep, '02 boss-on-plate foot');
  assert.ok(vol > res.volumeBeforeMM3, 'concave boss foot fillet adds material');
});

test('03. Post-boolean boss top circular edge convex fillet', () => {
  const plate = makeBox(-25, -25, 0, 25, 25, 8, 'plate');
  const boss = makeCylinderZ(0, 0, 8, 8, 22, 'boss');
  const united = booleanAnalytic(plate, boss, 'union', { id: 'plate_boss' });

  const topBossEdges = edgesMatching(united, n => n.includes('boss.top') && n.includes('boss.side'));
  assert.ok(topBossEdges.length >= 1);

  const res = filletEdgesResilient(united, topBossEdges, 2.0, { id: 'f03' });
  const vol = assertWatertightSolid(res.brep, '03 boss top rim');
  assert.ok(vol < res.volumeBeforeMM3);
});

test('04. Post-boolean rectangular pocket top rim (4-edge planar-planar loop)', () => {
  const block = makeBox(-20, -20, 0, 20, 20, 15, 'blk');
  const pocket = makeBox(-10, -8, 7, 10, 8, 20, 'pkt');
  const cut = booleanAnalytic(block, pocket, 'difference', { id: 'blk_pkt' });

  const rimEdges = edgesMatching(cut, n => n.includes('blk.top') && n.includes('pkt.'));
  assert.equal(rimEdges.length, 4);

  const res = filletEdgesResilient(cut, rimEdges, 1.5, { id: 'f04' });
  const vol = assertWatertightSolid(res.brep, '04 pocket top rim');
  assert.ok(vol < res.volumeBeforeMM3);
});

test('05. Post-boolean rectangular pocket floor concave loop fillet', () => {
  const block = makeBox(-20, -20, 0, 20, 20, 15, 'blk');
  const pocket = makeBox(-10, -8, 7, 10, 8, 20, 'pkt');
  const cut = booleanAnalytic(block, pocket, 'difference', { id: 'blk_pkt' });

  const floorEdges = edgesMatching(cut, n => n.includes('pkt.bottom') && n.includes('pkt.side'));
  assert.equal(floorEdges.length, 4);

  const res = filletEdgesResilient(cut, floorEdges, 1.5, { id: 'f05' });
  const vol = assertWatertightSolid(res.brep, '05 pocket floor');
  assert.ok(vol > res.volumeBeforeMM3);
});

test('06. Post-boolean pocket vertical corner edges concave fillet', () => {
  const block = makeBox(-20, -20, 0, 20, 20, 15, 'blk');
  const pocket = makeBox(-10, -8, 7, 10, 8, 20, 'pkt');
  const cut = booleanAnalytic(block, pocket, 'difference', { id: 'blk_pkt' });

  const cornerEdges = edgesMatching(cut, n => {
    const parts = n.split('|');
    return parts.length === 2 && parts[0].startsWith('pkt.side') && parts[1].startsWith('pkt.side');
  });
  assert.equal(cornerEdges.length, 4);

  const res = filletEdgesResilient(cut, cornerEdges, 2.0, { id: 'f06' });
  const vol = assertWatertightSolid(res.brep, '06 pocket vertical corners');
  assert.ok(vol > res.volumeBeforeMM3);
});

test('07. Post-boolean open slot cut through block: split top edges expanded & filleted', () => {
  const block = makeBox(-20, -15, 0, 20, 15, 12, 'blk');
  const slot = makeBox(-5, -20, 6, 5, 20, 16, 'slot');
  const cut = booleanAnalytic(block, slot, 'difference', { id: 'blk_slot' });

  const slotTopEdges = edgesMatching(cut, n => n.includes('blk.top') && n.includes('slot.side'));
  assert.ok(slotTopEdges.length >= 2);

  const res = filletEdgesResilient(cut, slotTopEdges, 1.5, { id: 'f07' });
  const vol = assertWatertightSolid(res.brep, '07 open slot top edges');
  assert.ok(vol < res.volumeBeforeMM3);
});

test('08. Post-boolean split colinear edge auto-expansion via base face-pair name', () => {
  const block = makeBox(0, 0, 0, 40, 30, 15, 'blk');
  const notch = makeBox(15, -2, 8, 25, 10, 20, 'notch');
  const cut = booleanAnalytic(block, notch, 'difference', { id: 'blk_notch' });

  // blk.side0|blk.top is split into #1 and #2 by the notch cut!
  const splitFrontTop = edgesMatching(cut, n => n.includes('blk.top') && n.includes('blk.side0'));
  assert.ok(splitFrontTop.length >= 2, `expected split pieces, got ${splitFrontTop.join(', ')}`);

  // Pass only ONE split piece name; healPostBooleanFilletChains expands all siblings cleanly!
  const heal = healPostBooleanFilletChains(cut, [splitFrontTop[0]]);
  assert.equal(heal.resolvedEdgeNames.length, splitFrontTop.length);
  assert.ok(heal.mergedSplitGroups.length >= 1);

  const res = filletEdgesResilient(cut, [splitFrontTop[0]], 1.5, { id: 'f08' });
  assertWatertightSolid(res.brep, '08 split colinear edge auto-expansion');
});

test('09. Post-boolean cylinder-on-box union with dome-on-box top fillet', () => {
  const box = makeBox(-20, -20, 0, 20, 20, 10, 'box');
  const domeRes = buildDomeOnFace({
    brep: box,
    face: 'box.top',
    height: 6,
    shape: 'spherical',
    id: 'dome',
  });
  assertWatertightSolid(domeRes.brep, '09 dome-on-box input');

  // Fillet the outer bottom box edges on the dome-on-box solid
  const bottomEdges = edgesMatching(domeRes.brep, n => n.includes('box.bottom'));
  assert.ok(bottomEdges.length >= 4);

  const res = filletEdgesResilient(domeRes.brep, bottomEdges, 1.5, { id: 'f09' });
  assertWatertightSolid(res.brep, '09 dome-on-box bottom fillet');
});

test('10. Post-boolean T-pipe (curved-to-curved cylinder intersection) concave seam fillet', () => {
  const mainPipe = makeCylinderZ(0, 0, 10, -25, 25, 'main');
  const rawBranch = makeCylinderZ(0, 0, 6, 0, 25, 'branch');
  // Rotate branch 90° around Y so its axis runs along +X
  const branch = transformBrep(rawBranch, {
    matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    offset: [0, 0, 0],
  });
  const tee = booleanAnalytic(mainPipe, branch, 'union', { id: 'tee' });
  assertWatertightSolid(tee, '10 tee input');

  const seamEdges = edgesMatching(tee, n => n.includes('main.side') && n.includes('branch.side'));
  assert.ok(seamEdges.length >= 1, 'expected curved-curved T-pipe seam edges');

  const heal = healPostBooleanFilletChains(tee, seamEdges);
  assert.equal(heal.chains[0].seamKind, 'curved-curved');
  assert.equal(heal.chains[0].closed, true);

  const res = filletEdgesResilient(tee, seamEdges, 1.5, { id: 'f10' });
  const vol = assertWatertightSolid(res.brep, '10 T-pipe curved-curved fillet');
  assert.ok(vol > res.volumeBeforeMM3);
});

test('11. Post-boolean cross-bore plate: two through-holes filleted in resilient multi-chain call', () => {
  const plate = makeBox(-30, -15, 0, 30, 15, 10, 'plate');
  const h1 = makeCylinderZ(-12, 0, 5, -2, 12, 'h1');
  const h2 = makeCylinderZ(12, 0, 5, -2, 12, 'h2');
  const cut1 = booleanAnalytic(plate, h1, 'difference', { id: 'c1' });
  const cut2 = booleanAnalytic(cut1, h2, 'difference', { id: 'c2' });

  const rims = edgesMatching(cut2, n => n.includes('plate.top') && (n.includes('h1.') || n.includes('h2.')));
  assert.ok(rims.length >= 2);

  const heal = healPostBooleanFilletChains(cut2, rims);
  assert.equal(heal.chains.length, 2);

  const res = filletEdgesResilient(cut2, rims, 1.2, { id: 'f11' });
  assertWatertightSolid(res.brep, '11 dual through-hole rims');
});

test('12. Post-boolean tangent seam auto-dropping when mixed with sharp edges', () => {
  const box = makeBox(0, 0, 0, 30, 20, 15, 'box');
  // First fillet one vertical edge -> creates tangent seams
  const vEdge = edgesMatching(box, n => n === 'box.side0|box.side1')[0];
  const filleted = finishBrepEdges(box, [vEdge], 3, 'fillet', 'f_init');

  const tangentSeam = edgesMatching(filleted, n => n.includes('f_init.face') && n.includes('box.side0'))[0];
  const sharpOpposite = edgesMatching(filleted, n => n === 'box.side2|box.side3')[0];
  assert.ok(tangentSeam && sharpOpposite);

  const heal = healPostBooleanFilletChains(filleted, [tangentSeam, sharpOpposite]);
  assert.equal(heal.droppedTangentEdges.length, 1);
  assert.deepEqual(heal.resolvedEdgeNames, [sharpOpposite]);

  const res = filletEdgesResilient(filleted, [tangentSeam, sharpOpposite], 2.5, { id: 'f12' });
  assert.equal(res.droppedTangentEdges.length, 1);
  assertWatertightSolid(res.brep, '12 mixed tangent + sharp edge');
});

// ============================================================================
// PILLAR 2: Overflow / Roll-Over Fillet & Narrow-Face Consumption
// ============================================================================

test('13. Overflow fillet on narrow stepped ledge (radius > step height, smooth/cliff rollover)', () => {
  const stepped = makeSteppedBlock(12, 3, 40, 30, 12);
  // Top outer edge of the 3mm-tall riser step; request R=5mm (> 3mm wall!)
  const riserStepEdges = edgesMatching(stepped, n => n.includes('riser.top') && n.includes('riser.side'));
  // Pick the inner edge dropping down to base.top (where riser side wall is only 3mm high)
  const dropEdge = riserStepEdges.find(name => {
    const analysis = analyzeFilletOverflow(stepped, [name], 5.0);
    return analysis.edges[0]?.overflowDetected === true;
  });
  assert.ok(dropEdge, 'should identify narrow 3mm riser drop edge with overflowDetected');

  const analysis = analyzeFilletOverflow(stepped, [dropEdge], 5.0);
  assert.equal(analysis.edges[0].overflowDetected, true);
  assert.ok(analysis.edges[0].minReachMM <= 3.01);
  assert.equal(analysis.feasible, true);

  const res = filletEdgesResilient(stepped, [dropEdge], 5.0, { id: 'f13' });
  assert.ok(
    res.strategy === 'cliff-rollover' || res.strategy === 'smooth-overflow',
    `expected overflow/rollover strategy, got ${res.strategy}`,
  );
  assertWatertightSolid(res.brep, '13 stepped ledge overflow R=5 on 3mm wall');
});

test('14. Overflow fillet on narrow L-profile flange (radius > 4mm wall thickness)', () => {
  const lblock = makeLProfileBlock('l14', 4, 20, 30, 25);
  // Find the convex top edge of the 4mm vertical flange where one face is 4mm wide
  const candidate = lblock.edges
    .filter(e => e.name)
    .map(e => e.name)
    .find(name => {
      const a = analyzeFilletOverflow(lblock, [name], 6.0);
      return a.feasible && a.edges[0]?.overflowDetected === true;
    });
  assert.ok(candidate, 'should find overflow-eligible narrow flange edge');

  const res = filletEdgesResilient(lblock, [candidate], 6.0, { id: 'f14' });
  assert.ok(res.strategy === 'cliff-rollover' || res.strategy === 'smooth-overflow');
  assertWatertightSolid(res.brep, '14 L-profile flange overflow R=6 on 4mm wall');
});

test('15. Prior chamfer consumption: larger fillet overtakes existing 2mm chamfer bevel', () => {
  const box = makeBox(0, 0, 0, 40, 30, 20, 'box');
  const topFront = 'box.side0|box.top';
  const chamfered = finishBrepEdges(box, [topFront], 2.0, 'chamfer', 'ch15');

  // Now select one of the chamfer boundary edges and request R=7.5mm (setback 3.11mm > 2.828mm chamfer strip!)
  const chEdge = edgesMatching(chamfered, n => n.includes('ch15.face') && n.includes('box.top'))[0];
  assert.ok(chEdge, 'should find chamfer boundary edge');

  const analysis = analyzeFilletOverflow(chamfered, [chEdge], 7.5);
  assert.equal(analysis.edges[0].overflowDetected, true);
  assert.equal(analysis.feasible, true);

  const res = filletEdgesResilient(chamfered, [chEdge], 7.5, { id: 'f15' });
  assert.ok(
    res.strategy === 'smooth-overflow' || res.strategy === 'cliff-rollover' || res.strategy === 'consume-narrow-face',
    `expected overflow/consume strategy, got ${res.strategy}`,
  );
  assertWatertightSolid(res.brep, '15 chamfer consumption by R=7.5 fillet');
});

test('16. Prior chamfer consumption via explicit consume-narrow-face when radius is large (R=8mm)', () => {
  const box = makeBox(0, 0, 0, 40, 30, 20, 'box');
  const topFront = 'box.side0|box.top';
  const chamfered = finishBrepEdges(box, [topFront], 2.0, 'chamfer', 'ch16');
  const chEdge = edgesMatching(chamfered, n => n.includes('ch16.face') && n.includes('box.side0'))[0];
  assert.ok(chEdge);

  const res = filletEdgesResilient(chamfered, [chEdge], 8.0, { id: 'f16' });
  const vol = assertWatertightSolid(res.brep, '16 large R=8 fillet overtaking 2mm chamfer');
  assert.ok(vol < res.volumeBeforeMM3);
});

test('17. Asymmetric chamfer consumption: R=6mm fillet rolls across 1.5x3mm bevel', () => {
  const box = makeBox(0, 0, 0, 40, 30, 20, 'box');
  const chamfered = finishBrepEdges(box, ['box.side0|box.top'], 1.5, 'chamfer', 'ch17', {
    chamfer: { distance2: 3.0 },
  });
  const chEdge = edgesMatching(chamfered, n => n.includes('ch17.face') && n.includes('box.top'))[0];
  assert.ok(chEdge);

  const res = filletEdgesResilient(chamfered, [chEdge], 6.0, { id: 'f17' });
  assertWatertightSolid(res.brep, '17 asymmetric chamfer overflow');
});

test('18. Thin plate edge roll-over (plate thickness 4mm, fillet R=6mm)', () => {
  const plate = makeBox(0, 0, 0, 40, 30, 4, 'thin');
  const edge = 'thin.side0|thin.top';

  const analysis = analyzeFilletOverflow(plate, [edge], 6.0);
  assert.equal(analysis.edges[0].overflowDetected, true);
  assert.equal(analysis.edges[0].narrowFaceName, 'thin.side0');

  const res = filletEdgesResilient(plate, [edge], 6.0, { id: 'f18' });
  assert.equal(res.strategy, 'cliff-rollover');
  assertWatertightSolid(res.brep, '18 thin plate R=6 on 4mm thickness');
});

test('19. Concave step corner overflow (base.top meets 3mm riser wall, R=4.5mm)', () => {
  const stepped = makeSteppedBlock(15, 3, 40, 30, 12);
  const concaveStepEdge = edgesMatching(stepped, n => n.includes('base.top') && n.includes('riser.side'))[0];
  assert.ok(concaveStepEdge, 'should find concave step edge');

  const analysis = analyzeFilletOverflow(stepped, [concaveStepEdge], 4.5);
  assert.equal(analysis.edges[0].convexity, 'concave');
  assert.equal(analysis.edges[0].overflowDetected, true);

  const res = filletEdgesResilient(stepped, [concaveStepEdge], 4.5, { id: 'f19' });
  const vol = assertWatertightSolid(res.brep, '19 concave step overflow R=4.5 on 3mm riser');
  assert.ok(vol > res.volumeBeforeMM3);
});

test('20. Multi-step staircase: two independent step edges filleted across waves', () => {
  const base = makeBox(0, 0, 0, 50, 30, 10, 's0');
  const s1 = makeBox(0, 0, 10, 30, 30, 15, 's1');
  const s2 = makeBox(0, 0, 15, 12, 30, 20, 's2');
  const u1 = booleanAnalytic(base, s1, 'union', { id: 'u1' });
  const stair = booleanAnalytic(u1, s2, 'union', { id: 'u2' });

  const e1 = edgesMatching(stair, n => n.includes('s0.top') && n.includes('s1.side'))[0];
  const e2 = edgesMatching(stair, n => n.includes('s1.top') && n.includes('s2.side'))[0];
  assert.ok(e1 && e2);

  const res = filletEdgesResilient(stair, [e1, e2], 2.0, { id: 'f20' });
  assertWatertightSolid(res.brep, '20 staircase two concave step edges');
});

test('21. Post-boolean counterbored hole: outer + inner circular rims filleted together', () => {
  const block = makeBox(-25, -25, 0, 25, 25, 16, 'blk');
  const cbore = makeCylinderZ(0, 0, 10, 10, 20, 'cbore');
  const bore = makeCylinderZ(0, 0, 5, -2, 12, 'bore');
  const c1 = booleanAnalytic(block, cbore, 'difference', { id: 'c1' });
  const c2 = booleanAnalytic(c1, bore, 'difference', { id: 'c2' });

  const topRim = edgesMatching(c2, n => n.includes('blk.top') && n.includes('cbore.'));
  const stepRim = edgesMatching(c2, n => n.includes('cbore.bottom') && n.includes('bore.'));
  assert.ok(topRim.length >= 1 && stepRim.length >= 1);

  const res = filletEdgesResilient(c2, [...topRim, ...stepRim], 1.2, { id: 'f21' });
  assertWatertightSolid(res.brep, '21 counterbore two circular rims');
});

test('22. Post-boolean boss-with-through-hole: outer boss top + inner bore rim', () => {
  const plate = makeBox(-25, -25, 0, 25, 25, 8, 'plate');
  const boss = makeCylinderZ(0, 0, 10, 8, 20, 'boss');
  const hole = makeCylinderZ(0, 0, 5, -2, 24, 'hole');
  const u = booleanAnalytic(plate, boss, 'union', { id: 'u' });
  const part = booleanAnalytic(u, hole, 'difference', { id: 'part' });

  const bossTop = edgesMatching(part, n => n.includes('boss.top') && n.includes('boss.side'));
  const holeTop = edgesMatching(part, n => n.includes('boss.top') && n.includes('hole.side'));
  assert.ok(bossTop.length >= 1 && holeTop.length >= 1);

  const res = filletEdgesResilient(part, [...bossTop, ...holeTop], 1.5, { id: 'f22' });
  assertWatertightSolid(res.brep, '22 boss with through hole');
});

test('23. Post-boolean box-with-pocket + outer corner fillet combined', () => {
  const block = makeBox(-20, -20, 0, 20, 20, 15, 'blk');
  const pocket = makeBox(-8, -8, 8, 8, 8, 20, 'pkt');
  const cut = booleanAnalytic(block, pocket, 'difference', { id: 'cut' });

  const outerVerts = edgesMatching(cut, n => {
    const p = n.split('|');
    return p.length === 2 && p[0].startsWith('blk.side') && p[1].startsWith('blk.side');
  });
  assert.equal(outerVerts.length, 4);

  const res = filletEdgesResilient(cut, outerVerts, 3.0, { id: 'f23' });
  assertWatertightSolid(res.brep, '23 pocketed block outer corners');
});

test('24. Post-boolean shallow ledge on circular boss (overflow on short 2.5mm boss)', () => {
  const plate = makeBox(-25, -25, 0, 25, 25, 10, 'plate');
  const shortBoss = makeCylinderZ(0, 0, 10, 10, 12.5, 'sboss');
  const part = booleanAnalytic(plate, shortBoss, 'union', { id: 'part' });

  const bossTopRim = edgesMatching(part, n => n.includes('sboss.top') && n.includes('sboss.side'));
  assert.ok(bossTopRim.length >= 1);

  // R=3.5mm > 2.5mm boss height -> rolls over via cliff/overflow arcTool
  const res = filletEdgesResilient(part, bossTopRim, 3.5, { id: 'f24' });
  assertWatertightSolid(res.brep, '24 short circular boss overflow R=3.5 on 2.5mm height');
});

// ============================================================================
// PILLAR 3: Refusals, Diagnostics & Boundary Invariants
// ============================================================================

test('25. Refusal: non-positive or NaN radius emits structured INVALID_RADIUS diagnostic', () => {
  const box = makeBox(0, 0, 0, 20, 20, 20, 'box');
  const analysisZero = analyzeFilletOverflow(box, ['box.side0|box.top'], 0);
  assert.equal(analysisZero.feasible, false);
  assert.equal(analysisZero.diagnostics[0].diagnosticCode, 'INVALID_RADIUS');

  assert.throws(
    () => filletEdgesResilient(box, ['box.side0|box.top'], -2),
    err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'INVALID_RADIUS',
  );
  assert.throws(
    () => filletEdgesResilient(box, ['box.side0|box.top'], Number.NaN),
    err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'INVALID_RADIUS',
  );
});

test('26. Refusal: non-existent edge emits structured SELECTION_NOT_FOUND diagnostic', () => {
  const box = makeBox(0, 0, 0, 20, 20, 20, 'box');
  const analysis = analyzeFilletOverflow(box, ['nonexistent.edge'], 2.0);
  assert.equal(analysis.feasible, false);
  assert.equal(analysis.diagnostics[0].diagnosticCode, 'SELECTION_NOT_FOUND');

  assert.throws(
    () => filletEdgesResilient(box, ['nonexistent.edge'], 2.0),
    err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'SELECTION_NOT_FOUND',
  );
});

test('27. Refusal: selecting ONLY tangent seam edges emits TANGENT_FACES diagnostic', () => {
  const box = makeBox(0, 0, 0, 30, 20, 15, 'box');
  const filleted = finishBrepEdges(box, ['box.side0|box.side1'], 3, 'fillet', 'f27');
  const tangentSeam = edgesMatching(filleted, n => n.includes('f27.face') && n.includes('box.side0'))[0];
  assert.ok(tangentSeam);

  const analysis = analyzeFilletOverflow(filleted, [tangentSeam], 2.0);
  assert.equal(analysis.feasible, false);
  assert.equal(analysis.diagnostics[0].diagnosticCode, 'TANGENT_FACES');

  assert.throws(
    () => filletEdgesResilient(filleted, [tangentSeam], 2.0),
    err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'TANGENT_FACES',
  );
});

test('28. Refusal: impossible radius exceeding entire body emits RADIUS_EXCEEDS_FACE diagnostic', () => {
  const cube = makeBox(0, 0, 0, 10, 10, 10, 'cube');
  const analysis = analyzeFilletOverflow(cube, ['cube.side0|cube.top'], 50.0);
  assert.equal(analysis.feasible, false);
  assert.equal(analysis.recommendedStrategy, 'unfeasible');
  assert.equal(analysis.diagnostics[0].diagnosticCode, 'RADIUS_EXCEEDS_FACE');

  assert.throws(
    () => filletEdgesResilient(cube, ['cube.side0|cube.top'], 50.0),
    err => err instanceof BrepError && /RADIUS_EXCEEDS_FACE|too large/i.test(err.message),
  );
});
