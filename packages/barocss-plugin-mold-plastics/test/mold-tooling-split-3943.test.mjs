import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  prismaticFromProfile,
  transformBrep,
} from '@barocss/cad';
import {
  buildMoldPartingAndShutOffs,
  buildMoldToolingSplit,
} from '../src/index.ts';

function makeBox(id, x0, x1, y0, y1, z0, z1) {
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
      tag: id,
    }),
    { id },
  );
}

function makeCylinder(id, radius, height, from = 0) {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [radius, 0], end: [-radius, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [-radius, 0], end: [radius, 0], center: [0, 0], direction: 'ccw' },
      ],
      from,
      height,
      tag: id,
    }),
    { id },
  );
}

function intersectionVolume(a, b) {
  try {
    const inter = booleanAnalytic(a, b, 'intersection', { id: 'inter_check_3943' });
    if (!inter || inter.faces.length === 0) return 0;
    const v = brepMassProperties(inter, 1).volume;
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch (err) {
    if (err && /empty|disjoint|do not overlap|no intersection/i.test(String(err.message ?? ''))) return 0;
    throw err;
  }
}

test('#3943 [1]: duplicate / subsumed sideCoreDirections skip empty difference cleanly with zero slider interference and exact volume conservation', () => {
  const block = makeBox('uc_block', -20, 20, -15, 15, 0, 20);
  const pocket = makeBox('uc_pocket', 8, 22, -6, 6, 6, 14);
  const part = booleanAnalytic(block, pocket, 'difference', { id: 'part_dup_slider' });
  const partVol = brepMassProperties(part, 1).volume;

  // Duplicate identical directions [[1,0,0], [1,0,0]] must produce 1 slider (second subsumed -> skipped!)
  const splitDup = buildMoldToolingSplit({
    id: 'dup_slider_mold',
    part,
    pullDirection: [0, 0, 1],
    moldBlockPaddingMM: 15,
    moldBlockMarginZMM: 10,
    sideCoreDirections: [[1, 0, 0], [1, 0, 0]],
  });

  assert.equal(splitDup.sideCoreSolids.length, 1, 'duplicate subsumed +X slider must be skipped');
  assert.equal(splitDup.strictValid.cavity, true);
  assert.equal(splitDup.strictValid.core, true);
  assert.equal(splitDup.strictValid.sideCores, true);

  const vDup = splitDup.volumesMM3;
  const sideVolDup = splitDup.sideCoreSolids.reduce((acc, s) => acc + s.volumeMM3, 0);
  assert.ok(Math.abs((vDup.cavityPocket + vDup.corePocket) - partVol) < 1e-2);
  const conservedDup = vDup.cavitySolid + vDup.coreSolid + sideVolDup + vDup.cavityPocket + vDup.corePocket;
  assert.ok(
    Math.abs(conservedDup - vDup.moldBlockTotal) < 1e-2,
    `volume conservation failed: ${conservedDup} vs ${vDup.moldBlockTotal}`,
  );
  assert.ok(intersectionVolume(splitDup.sideCoreSolids[0].solid, splitDup.cavitySolid) < 1e-3);
  assert.ok(intersectionVolume(splitDup.sideCoreSolids[0].solid, splitDup.coreSolid) < 1e-3);
  assert.ok(intersectionVolume(splitDup.sideCoreSolids[0].solid, part) < 1e-3);

  // Mixed duplicate + distinct opposite direction [[1,0,0], [2,0,0], [-1,0,0]] -> 2 disjoint sliders
  const splitMixed = buildMoldToolingSplit({
    id: 'mixed_slider_mold',
    part,
    pullDirection: [0, 0, 1],
    moldBlockPaddingMM: 15,
    moldBlockMarginZMM: 10,
    sideCoreDirections: [[1, 0, 0], [2, 0, 0], [-1, 0, 0]],
  });

  assert.equal(splitMixed.sideCoreSolids.length, 2, 'subsumed [2,0,0] skipped while distinct [-1,0,0] retained');
  assert.equal(splitMixed.strictValid.cavity, true);
  assert.equal(splitMixed.strictValid.core, true);
  assert.equal(splitMixed.strictValid.sideCores, true);
  assert.ok(
    intersectionVolume(splitMixed.sideCoreSolids[0].solid, splitMixed.sideCoreSolids[1].solid) < 1e-3,
    'sliders must not interfere with each other',
  );
  const vMix = splitMixed.volumesMM3;
  const sideVolMix = splitMixed.sideCoreSolids.reduce((acc, s) => acc + s.volumeMM3, 0);
  const conservedMix = vMix.cavitySolid + vMix.coreSolid + sideVolMix + vMix.cavityPocket + vMix.corePocket;
  assert.ok(
    Math.abs(conservedMix - vMix.moldBlockTotal) < 1e-2,
    `mixed slider conservation failed: ${conservedMix} vs ${vMix.moldBlockTotal}`,
  );
});

test('#3943 [2]: curved cylindrical face with radial through-hole builds strict-valid curved shut-off patches (no edge-not-on-surface)', () => {
  const R = 15;
  const H = 30;
  const holeR = 4;
  const mainCyl = makeCylinder('main_cyl', R, H, 0);

  // Build radial through-pin along Y centered at (0, 0, 15): rotate Z-cylinder around X by -90 deg
  // (x, y, z) -> (x, z, -y) + [0, 0, 15], piercing cleanly through both cylindrical half-walls
  const zPin = makeCylinder('z_pin', holeR, 40, -20);
  const yPin = transformBrep(zPin, {
    matrix: [
      1, 0, 0,
      0, 0, 1,
      0, -1, 0,
    ],
    offset: [0, 0, 15],
  });
  const cylWithRadialHole = booleanAnalytic(mainCyl, yPin, 'difference', { id: 'cyl_radial_hole' });
  assert.equal(checkBrep(cylWithRadialHole, { strict: true }).valid, true);

  // Confirm the boolean produced at least 2 inner loops on curved cylindrical wall(s)
  const innerLoops = cylWithRadialHole.loops.filter((l) => l.kind === 'inner');
  assert.ok(innerLoops.length >= 2, `expected >= 2 radial hole inner loops on cylinder, got ${innerLoops.length}`);

  const ps = buildMoldPartingAndShutOffs(cylWithRadialHole, [0, 0, 1], 15, 'radiated');
  assert.ok(ps.shutOffs.length >= 2, `expected >= 2 curved shut-off sheets, got ${ps.shutOffs.length}`);

  const flatCircleArea = Math.PI * holeR * holeR; // ~50.265 mm²; curved cylindrical patch is slightly larger (~51.2 mm²)
  for (const so of ps.shutOffs) {
    const chk = checkBrep(so.sheet, { strict: true });
    assert.equal(
      chk.valid,
      true,
      `curved shut-off ${so.id} must pass strict checkBrep (got issues: ${JSON.stringify(chk.issues)})`,
    );
    assert.ok(
      so.surface.degreeU > 1 || so.surface.degreeV > 1 || so.sheet.faces[0]?.analytic?.kind === 'cylinder',
      `curved shut-off ${so.id} must retain curved host surface (not planar quad)`,
    );
    assert.ok(
      so.areaMM2 >= flatCircleArea * 0.95 && so.areaMM2 < flatCircleArea * 1.3,
      `curved shut-off ${so.id} area ${so.areaMM2.toFixed(2)} mm² out of expected range around ${flatCircleArea.toFixed(2)} mm²`,
    );
  }
});

test('#3943 [3]: ruled parting skirt handles concave L-shape vertex at exact centroid (cU, cV) without self-intersection, and tiny padding guards slider bounds', () => {
  // Concave L-shape whose inner corner (0, 0) equals the exact vertex centroid (0, 0)
  const lPrism = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-10, -10] },
        { kind: 'line', start: [10, -10] },
        { kind: 'line', start: [10, 0] },
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [0, 10] },
        { kind: 'line', start: [-10, 10] },
      ],
      from: 0,
      height: 20,
      tag: 'l_prism',
    }),
    { id: 'l_prism' },
  );
  assert.equal(checkBrep(lPrism, { strict: true }).valid, true);

  const ps = buildMoldPartingAndShutOffs(lPrism, [0, 0, 1], 15, 'ruled');
  const chk = checkBrep(ps.partingSheet, { strict: true });
  assert.equal(chk.valid, true, `ruled L-shape partingSheet must be strict valid: ${JSON.stringify(chk.issues)}`);

  // Outer vertex paired with concave corner (0, 0) must extend into (+25, +25), NOT collide with (25, 0)!
  const innerVerts = ps.partingSheet.vertices.filter((v) => v.id.startsWith('pi'));
  const outerVerts = ps.partingSheet.vertices.filter((v) => v.id.startsWith('po'));
  assert.equal(innerVerts.length, outerVerts.length);

  const cornerIdx = innerVerts.findIndex(
    (v) => Math.abs(v.point[0]) < 1e-6 && Math.abs(v.point[1]) < 1e-6,
  );
  assert.ok(cornerIdx >= 0, 'expected concave vertex at (0, 0) in parting sheet');
  const cornerOuter = outerVerts[cornerIdx].point;
  assert.ok(
    cornerOuter[0] > 20 && cornerOuter[1] > 20,
    `concave corner (0,0) outer extension must reach (+25,+25) quadrant, got [${cornerOuter[0]}, ${cornerOuter[1]}]`,
  );

  // All outer vertices must be distinct (no collapsed/duplicate ray endpoints)
  for (let i = 0; i < outerVerts.length; i++) {
    const a = outerVerts[i].point;
    const b = outerVerts[(i + 1) % outerVerts.length].point;
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-3, `outer edge ${i} collapsed to zero length`);
  }

  // Tiny positive moldBlockPaddingMM (1e-4) with sideCoreDirections must NOT create inverted/degenerate sliders
  const box = makeBox('tiny_pad_box', -20, 20, -15, 15, 0, 20);
  const splitTiny = buildMoldToolingSplit({
    id: 'tiny_pad_mold',
    part: box,
    pullDirection: [0, 0, 1],
    moldBlockPaddingMM: 1e-4,
    moldBlockMarginZMM: 5,
    sideCoreDirections: [[1, 0, 0]],
  });
  assert.equal(splitTiny.strictValid.cavity, true);
  assert.equal(splitTiny.strictValid.core, true);
  assert.equal(splitTiny.strictValid.sideCores, true);
  assert.equal(splitTiny.sideCoreSolids.length, 0, 'degenerate <= 1e-4 sliver slider must be skipped cleanly');
  const vTiny = splitTiny.volumesMM3;
  const conservedTiny = vTiny.cavitySolid + vTiny.coreSolid + vTiny.cavityPocket + vTiny.corePocket;
  assert.ok(Math.abs(conservedTiny - vTiny.moldBlockTotal) < 1e-2);
});

test('#4054 [1]: side-core slider that completely consumes cavitySolid throws [MOLD_BOOLEAN_FAILED] instead of leaving unsubtracted interfering cavity', () => {
  // H-block with undercut waist (top flange [-10,10]^2 x [16,20], bottom flange [0,4], central post [-4,4]^2 x [4,16])
  const outer = makeBox('h_outer', -10, 10, -10, 10, 0, 20);
  const waistGrooveOuter = makeBox('h_groove_out', -11, 11, -11, 11, 4, 16);
  const waistPost = makeBox('h_post', -4, 4, -4, 4, 3, 17);
  const groove = booleanAnalytic(waistGrooveOuter, waistPost, 'difference', { id: 'h_groove' });
  const hPart = booleanAnalytic(outer, groove, 'difference', { id: 'h_part_4054' });
  assert.equal(checkBrep(hPart, { strict: true }).valid, true);

  // With tiny moldBlockPaddingMM & moldBlockMarginZMM and partingZOverride near top, cavityAfterPart is valid (~4e-3 mm^3),
  // while the +Z side-core slider consumes >99.9% of cavityAfterPart (leaving <= 1e-6 mm^3 -> subtract returns 'empty').
  // buildMoldToolingSplit MUST throw [MOLD_BOOLEAN_FAILED] rather than retaining unsubtracted cavitySolid!
  assert.throws(
    () => buildMoldToolingSplit({
      id: 'consumed_cavity_4054',
      part: hPart,
      pullDirection: [0, 0, 1],
      partingZOverride: 20,
      moldBlockPaddingMM: 1e-4,
      moldBlockMarginZMM: 1e-5,
      sideCoreDirections: [[0, 0, 1]],
    }),
    /\[MOLD_BOOLEAN_FAILED\].*completely consumed cavity half/,
  );
});

test('#4054 [2]: curved host inner-loop shut-off whose strict B-Rep check fails for both senses returns null (never leaks invalid shut-off B-Rep)', () => {
  const mainCyl = makeCylinder('main_cyl_4054', 15, 30, 0);
  const zPin = makeCylinder('z_pin_4054', 4, 40, -20);
  const yPin = transformBrep(zPin, {
    matrix: [
      1, 0, 0,
      0, 0, 1,
      0, -1, 0,
    ],
    offset: [0, 0, 15],
  });
  const cylWithRadialHole = booleanAnalytic(mainCyl, yPin, 'difference', { id: 'cyl_radial_hole_4054' });
  assert.equal(checkBrep(cylWithRadialHole, { strict: true }).valid, true);

  // Baseline succeeds with >= 2 strict-valid curved shut-offs
  const baseline = buildMoldPartingAndShutOffs(cylWithRadialHole, [0, 0, 1], 15, 'radiated');
  assert.ok(baseline.shutOffs.length >= 2);

  // Corrupt one inner-loop edge curve so its control points sit 5 mm off the host cylinder surface;
  // both face.sense and flippedSense will fail strict checkBrep -> buildTrimmedInnerLoopShutOff MUST return null!
  const corrupted = structuredClone(cylWithRadialHole);
  const firstInnerLoop = corrupted.loops.find((l) => l.kind === 'inner');
  assert.ok(firstInnerLoop && firstInnerLoop.coedges.length > 0);
  const coedgeById = new Map(corrupted.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(corrupted.edges.map((e) => [e.id, e]));
  const targetCoedge = coedgeById.get(firstInnerLoop.coedges[0]);
  const targetEdge = targetCoedge ? edgeById.get(targetCoedge.edge) : undefined;
  assert.ok(targetEdge && Array.isArray(targetEdge.curve.controlPoints));
  targetEdge.curve.controlPoints = targetEdge.curve.controlPoints.map((pt) => [pt[0] + 5, pt[1] + 5, pt[2]]);

  const afterCorrupt = buildMoldPartingAndShutOffs(corrupted, [0, 0, 1], 15, 'radiated');
  assert.equal(
    afterCorrupt.shutOffs.length,
    baseline.shutOffs.length - 1,
    'corrupted curved inner loop must be dropped (return null) rather than emitting an invalid shut-off B-Rep',
  );
  for (const so of afterCorrupt.shutOffs) {
    const chk = checkBrep(so.sheet, { strict: true });
    assert.equal(chk.valid, true, `every returned shut-off must pass strict checkBrep: ${JSON.stringify(chk.issues)}`);
  }
});

test('#5100 [1]: repro_mold_4way stepped housing with orthogonal side-cores preserves exact pocket conservation, 0 mm^3 pairwise interference, and strictValid', () => {
  const lower = makeBox('m_low_5100', -32, 32, -26, 26, 0, 16);
  const upper = makeBox('m_up_5100', -24, 24, -19, 19, 14, 30);
  let part = booleanAnalytic(lower, upper, 'union', { id: 'm_step_5100' });
  part = booleanAnalytic(part, makeCylinder('m_z_5100', 7, 40, -4), 'difference', { id: 'm_wz_5100' });
  part = booleanAnalytic(
    part,
    transformBrep(makeCylinder('m_x_5100', 4.5, 24, 12), {
      matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
      offset: [0, 0, 8],
    }),
    'difference',
    { id: 'm_wxz_5100' },
  );
  part = booleanAnalytic(
    part,
    transformBrep(makeCylinder('m_y_5100', 4.0, 22, 10), {
      matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0],
      offset: [0, 0, 8],
    }),
    'difference',
    { id: 'm_housing_5100' },
  );

  const partVol = brepMassProperties(part, 1).volume;
  const t0 = performance.now();
  const split = buildMoldToolingSplit({
    part,
    id: 'repro_mold_4way',
    pullDirection: [0, 0, 1],
    sideCoreDirections: [[1, 0, 0], [0, 1, 0]],
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(split.strictValid.cavity, true);
  assert.equal(split.strictValid.core, true);
  assert.equal(split.strictValid.sideCores, true);
  assert.equal(split.sideCoreSolids.length, 2);
  const budgetMs = process.env.CI ? 2500 : 1000;
  assert.ok(elapsedMs < budgetMs, `repro_mold_4way should complete well under ${budgetMs} ms (got ${elapsedMs.toFixed(2)} ms)`);

  const v = split.volumesMM3;
  const sideVol = split.sideCoreSolids.reduce((acc, s) => acc + s.volumeMM3, 0);
  assert.ok(
    Math.abs((v.cavityPocket + v.corePocket) - partVol) < 1e-2,
    `pocket conservation failed: ${v.cavityPocket + v.corePocket} vs ${partVol}`,
  );
  const conserved = v.cavitySolid + v.coreSolid + sideVol + v.cavityPocket + v.corePocket;
  assert.ok(
    Math.abs(conserved - v.moldBlockTotal) < 1e-2,
    `total mold conservation failed: ${conserved} vs ${v.moldBlockTotal}`,
  );

  const solids = [
    ['part', part],
    ['cavity', split.cavitySolid],
    ['core', split.coreSolid],
    ...split.sideCoreSolids.map((s) => [s.id, s.solid]),
  ];
  for (let i = 0; i < solids.length; i++) {
    for (let j = i + 1; j < solids.length; j++) {
      const iv = intersectionVolume(solids[i][1], solids[j][1]);
      assert.ok(
        iv < 1e-3,
        `expected 0 mm^3 pairwise interference between ${solids[i][0]} and ${solids[j][0]} (got ${iv})`,
      );
    }
  }
});

test('#5100 [2]: straddling side-cores crossing partingZOverride preserve exact pocket conservation, strictValid, and 0 mm^3 pairwise interference', () => {
  const lower = makeBox('m_low_5100_str', -32, 32, -26, 26, 0, 16);
  const upper = makeBox('m_up_5100_str', -24, 24, -19, 19, 14, 30);
  let part = booleanAnalytic(lower, upper, 'union', { id: 'm_step_5100_str' });
  part = booleanAnalytic(
    part,
    transformBrep(makeCylinder('m_x_5100_str', 4.5, 24, 12), {
      matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
      offset: [0, 0, 8],
    }),
    'difference',
    { id: 'm_wx_5100_str' },
  );

  const partVol = brepMassProperties(part, 1).volume;
  // partingZOverride = 8 slices directly through the z = 8 side-hole bore, exercising the straddling-slider branch
  const split = buildMoldToolingSplit({
    part,
    id: 'repro_mold_straddle_5100',
    pullDirection: [0, 0, 1],
    partingZOverride: 8,
    sideCoreDirections: [[1, 0, 0]],
  });

  assert.equal(split.strictValid.cavity, true);
  assert.equal(split.strictValid.core, true);
  assert.equal(split.strictValid.sideCores, true);
  assert.equal(split.sideCoreSolids.length, 1);

  const v = split.volumesMM3;
  const sideVol = split.sideCoreSolids.reduce((acc, s) => acc + s.volumeMM3, 0);
  assert.ok(Math.abs((v.cavityPocket + v.corePocket) - partVol) < 1e-2);
  const conserved = v.cavitySolid + v.coreSolid + sideVol + v.cavityPocket + v.corePocket;
  assert.ok(Math.abs(conserved - v.moldBlockTotal) < 1e-2);
  assert.ok(intersectionVolume(split.sideCoreSolids[0].solid, split.cavitySolid) < 1e-3);
  assert.ok(intersectionVolume(split.sideCoreSolids[0].solid, split.coreSolid) < 1e-3);
  assert.ok(intersectionVolume(split.sideCoreSolids[0].solid, part) < 1e-3);
});

test('#5473 [1]: open-bottom drafted shell housing (60x40x20, +3 deg draft, 2mm shell, top Ø10 shutoff, side Ø6 undercut) produces male core protrusion, auto-inferred slider, zero die-lock, and exact volume conservation', () => {
  // Exact #5473 reproduction part: 60x40x20 box, +3 deg draft, open-bottom 2mm shell, top Ø10 hole, side Ø6 hole
  const shelled = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20, draft: 3 },
      { id: 'sh', kind: 'shell', target: 'ex', thickness: 2, open: ['ex.bottom'] },
    ],
  }).outputs[0].brep;

  const topHolePin = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk_top', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: { origin: [0, 0, 15], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'ex_top', kind: 'extrude', sketch: 'sk_top', height: 10 },
    ],
  }).outputs[0].brep;
  const withTopHole = booleanAnalytic(shelled, topHolePin, 'difference', { id: 'housing_top_hole' });

  const sideHolePin = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk_side', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3, plane: { origin: [20, 0, 9], normal: [1, 0, 0], xAxis: [0, 1, 0] } },
      { id: 'ex_side', kind: 'extrude', sketch: 'sk_side', height: 20 },
    ],
  }).outputs[0].brep;
  const housing = booleanAnalytic(withTopHole, sideHolePin, 'difference', { id: 'housing_5473' });
  assert.equal(checkBrep(housing, { strict: true }).valid, true, 'input housing B-Rep must be strict-valid');
  const partVol = brepMassProperties(housing, 1).volume;
  assert.ok(partVol > 9500 && partVol < 12000, `expected shelled housing volume ~10924 mm³, got ${partVol}`);

  // Run with default options (NO explicit sideCoreDirections)
  const split = buildMoldToolingSplit({
    id: 'housing_5473_split',
    part: housing,
    pullDirection: [0, 0, 1],
    minDraftAngleDeg: 1.5,
    moldBlockPaddingMM: 10,
    moldBlockMarginZMM: 15,
    partingMode: 'radiated',
  });

  assert.equal(split.strictValid.cavity, true, 'cavity must be strict-valid');
  assert.equal(split.strictValid.core, true, 'core must be strict-valid');
  assert.equal(split.strictValid.sideCores, true, 'sideCores must be strict-valid');

  // 1. Auto-inferred orthogonal slider for the side Ø6 undercut hole
  assert.ok(split.sideCoreSolids.length >= 1, `expected auto-inferred side-core slider, got ${split.sideCoreSolids.length}`);
  assert.ok((split.autoInferredSideCoreDirections?.length ?? 0) >= 1, 'expected autoInferredSideCoreDirections');
  assert.equal(split.unresolvedUndercutFaceIds?.length ?? 0, 0, 'all side-hole undercuts must be resolved by auto-inferred slider');

  // 2. Core must NOT degenerate into a flat 12-triangle slab (72,000 mm³): must have male interior protrusion up to Z = 18 mm
  const coreMaxZ = Math.max(...split.coreSolid.vertices.map((v) => v.point[2]));
  assert.ok(coreMaxZ >= 17.5, `core must protrude into interior hollow up to ~18 mm (got maxZ=${coreMaxZ})`);
  assert.ok(split.coreSolid.faces.length > 6, `core must not be a 6-face flat slab (got ${split.coreSolid.faces.length} faces)`);
  const flatSlabVol = 80 * 60 * 15; // 72,000 mm³
  assert.ok(
    split.volumesMM3.coreSolid > flatSlabVol + 25000,
    `coreSolid volume (${split.volumesMM3.coreSolid}) must include interior hollow male core (> ${flatSlabVol + 25000})`,
  );

  // 3. Zero die-lock: interior hollow probe [-10,10]x[-8,8]x[2,16] (vol = 4,480 mm³) must lie 100% in coreSolid and 0% in cavitySolid
  const interiorProbe = makeBox('interior_probe', -10, 10, -8, 8, 2, 16);
  const probeVol = 20 * 16 * 14;
  assert.ok(
    intersectionVolume(split.cavitySolid, interiorProbe) < 1e-3,
    'cavitySolid must NOT occupy the interior hollow (zero die-lock)',
  );
  const coreInHollow = intersectionVolume(split.coreSolid, interiorProbe);
  assert.ok(
    Math.abs(coreInHollow - probeVol) < 1e-2,
    `coreSolid must completely fill interior hollow probe (expected ${probeVol}, got ${coreInHollow})`,
  );

  // 4. Exact volume conservation: V_cavity + V_core + V_sideCores + V_part = V_mold_stock
  const v = split.volumesMM3;
  const sideVol = split.sideCoreSolids.reduce((acc, s) => acc + s.volumeMM3, 0);
  const mb = split.moldBlockBoundsLocal;
  const expectedStock = (mb.maxU - mb.minU) * (mb.maxV - mb.minV) * (mb.maxW - mb.minW);
  assert.ok(Math.abs(v.moldBlockTotal - expectedStock) < 1e-2, `moldBlockTotal=${v.moldBlockTotal} vs expectedStock=${expectedStock}`);
  assert.ok(
    Math.abs((v.cavitySolid + v.coreSolid + sideVol + partVol) - v.moldBlockTotal) < 1e-1,
    `conservation mismatch: cavity(${v.cavitySolid}) + core(${v.coreSolid}) + side(${sideVol}) + part(${partVol}) vs stock(${v.moldBlockTotal})`,
  );
  assert.ok(
    Math.abs((v.cavityPocket + v.corePocket) - partVol) < 1e-1,
    `pocket mismatch: ${v.cavityPocket + v.corePocket} vs ${partVol}`,
  );

  // 5. Zero pairwise interference between cavity, core, side-cores, and part
  assert.ok(intersectionVolume(split.cavitySolid, split.coreSolid) < 1e-2, 'cavity and core must not overlap');
  assert.ok(intersectionVolume(split.cavitySolid, housing) < 1e-2, 'cavity and part must not overlap');
  assert.ok(intersectionVolume(split.coreSolid, housing) < 1e-2, 'core and part must not overlap');
  for (const sc of split.sideCoreSolids) {
    assert.ok(intersectionVolume(sc.solid, split.cavitySolid) < 1e-2, `${sc.id} must not overlap cavity`);
    assert.ok(intersectionVolume(sc.solid, split.coreSolid) < 1e-2, `${sc.id} must not overlap core`);
    assert.ok(intersectionVolume(sc.solid, housing) < 1e-2, `${sc.id} must not overlap part`);
  }

  // 6. Ruled mode also succeeds cleanly with distinct partingSurface geometry
  const splitRuled = buildMoldToolingSplit({
    id: 'housing_5473_ruled',
    part: housing,
    pullDirection: [0, 0, 1],
    minDraftAngleDeg: 1.5,
    moldBlockPaddingMM: 10,
    moldBlockMarginZMM: 15,
    partingMode: 'ruled',
  });
  assert.equal(splitRuled.strictValid.cavity, true);
  assert.equal(splitRuled.strictValid.core, true);
  assert.ok(splitRuled.volumesMM3.coreSolid > flatSlabVol + 25000);
});

test('#5473 [2]: out-of-bounds partingZOverride (+60 / -40) clamps partingLine.partingZ consistently with partingW and emits [PARTING_Z_CLAMPED] warning', () => {
  const part = makeBox('clamp_box', -20, 20, -15, 15, 0, 20);

  const hi = buildMoldToolingSplit({ part, partingZOverride: 60 });
  assert.equal(hi.partingZClamped, true);
  assert.ok(Math.abs(hi.partingLine.partingZ - 20) < 1e-9, `expected clamped partingZ=20, got ${hi.partingLine.partingZ}`);
  assert.ok(Math.abs(hi.moldBlockBoundsLocal.partingW - 20) < 1e-9);
  assert.ok(hi.warnings?.some((w) => w.includes('[PARTING_Z_CLAMPED]')), `expected [PARTING_Z_CLAMPED] warning, got ${JSON.stringify(hi.warnings)}`);
  assert.equal(hi.strictValid.cavity, true);
  assert.equal(hi.strictValid.core, true);

  const lo = buildMoldToolingSplit({ part, partingZOverride: -40 });
  assert.equal(lo.partingZClamped, true);
  assert.ok(Math.abs(lo.partingLine.partingZ - 0) < 1e-9, `expected clamped partingZ=0, got ${lo.partingLine.partingZ}`);
  assert.ok(Math.abs(lo.moldBlockBoundsLocal.partingW - 0) < 1e-9);
  assert.ok(lo.warnings?.some((w) => w.includes('[PARTING_Z_CLAMPED]')));
  assert.equal(lo.strictValid.cavity, true);
  assert.equal(lo.strictValid.core, true);
});

test('#5473 [3]: blind open-bottom shell (no shutoff holes) and explicit non-covering slider report unresolved undercuts cleanly', () => {
  // Blind open-bottom cup: 40x30x20 outer, 2mm wall, open bottom at Z=0, NO top hole
  const blindCup = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20, draft: 3 },
      { id: 'sh', kind: 'shell', target: 'ex', thickness: 2, open: ['ex.bottom'] },
    ],
  }).outputs[0].brep;
  const cupVol = brepMassProperties(blindCup, 1).volume;

  const split = buildMoldToolingSplit({
    id: 'blind_cup_split',
    part: blindCup,
    pullDirection: [0, 0, 1],
    moldBlockPaddingMM: 10,
    moldBlockMarginZMM: 10,
  });
  assert.equal(split.strictValid.cavity, true);
  assert.equal(split.strictValid.core, true);
  const coreMaxZ = Math.max(...split.coreSolid.vertices.map((v) => v.point[2]));
  assert.ok(coreMaxZ >= 17.5, `blind cup core must protrude into hollow up to ~18 mm, got ${coreMaxZ}`);
  const v = split.volumesMM3;
  assert.ok(Math.abs((v.cavitySolid + v.coreSolid + cupVol) - v.moldBlockTotal) < 1e-1);

  // Explicit wrong-side slider (-X) on a +X side-pocket leaves +X undercuts unresolved and warns
  const blk = makeBox('uc_blk', -20, 20, -15, 15, 0, 20);
  const pkt = makeBox('uc_pkt', 10, 22, -5, 5, 6, 14);
  const ucPart = booleanAnalytic(blk, pkt, 'difference', { id: 'uc_only_plus_x' });
  const splitWrong = buildMoldToolingSplit({
    id: 'wrong_slider',
    part: ucPart,
    pullDirection: [0, 0, 1],
    sideCoreDirections: [[-1, 0, 0]],
  });
  assert.ok((splitWrong.unresolvedUndercutFaceIds?.length ?? 0) >= 1, 'expected unresolved undercuts when slider is on wrong side');
  assert.ok(splitWrong.warnings?.some((w) => w.includes('[UNRESOLVED_UNDERCUT]')));
});
