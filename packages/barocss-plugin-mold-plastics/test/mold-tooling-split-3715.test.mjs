import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  buildBrep,
  checkBrep,
  extrudeProfileWithHoles,
  faceGeometry,
  prismaticFromProfile,
} from '@barocss/cad';
import {
  buildMoldPartingAndShutOffs,
  buildMoldToolingSplit,
  classifyMoldFaces,
  extractPartingLine,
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
    const inter = booleanAnalytic(a, b, 'intersection', { id: 'inter_check' });
    if (!inter || inter.faces.length === 0) return 0;
    const v = brepMassProperties(inter, 1).volume;
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch (err) {
    // Disjoint solids raise empty-intersection BrepError; rethrow any unexpected error
    if (err && /empty|disjoint|do not overlap|no intersection/i.test(String(err.message ?? ''))) return 0;
    throw err;
  }
}

test('#3715 [1]: cylinder mold split subtracts true cylindrical B-Rep (exact pi*R^2*H pocket, circular parting line, radiated vs ruled distinct)', () => {
  const R = 15;
  const H = 20;
  const cyl = makeCylinder('cyl_15_20', R, H);
  const exactVol = Math.PI * R * R * H; // ~14137.167 mm³

  // 1. Parting line extracts true circular silhouette (NOT 4-point AABB square) and mid-height partingZ = 10
  const pl = extractPartingLine(cyl, [0, 0, 1], 1.5);
  assert.equal(pl.closed, true);
  assert.ok(pl.polyline.length >= 24, `expected curved circular polyline >= 24 pts, got ${pl.polyline.length}`);
  assert.ok(Math.abs(pl.partingZ - 10) < 1e-6, `expected mid-height partingZ=10, got ${pl.partingZ}`);
  for (const pt of pl.polyline) {
    const r = Math.hypot(pt[0], pt[1]);
    assert.ok(Math.abs(r - R) < 1e-4, `parting point radius ${r} must lie on circle R=${R}`);
  }

  // 2. Radiated vs Ruled parting surfaces have distinct geometry & pass strict checkBrep
  const pad = 15;
  const psRad = buildMoldPartingAndShutOffs(cyl, [0, 0, 1], pad, 'radiated');
  const psRul = buildMoldPartingAndShutOffs(cyl, [0, 0, 1], pad, 'ruled');
  assert.equal(checkBrep(psRad.partingSheet, { strict: true }).valid, true);
  assert.equal(checkBrep(psRul.partingSheet, { strict: true }).valid, true);

  const outerRadiiRad = psRad.partingSheet.vertices
    .filter((v) => v.id.startsWith('po'))
    .map((v) => Math.hypot(v.point[0], v.point[1]));
  const outerRadiiRul = psRul.partingSheet.vertices
    .filter((v) => v.id.startsWith('po'))
    .map((v) => Math.hypot(v.point[0], v.point[1]));
  // Radiated outer ring stays at constant radius R + pad = 30; Ruled reaches square corners (30*sqrt(2) ≈ 42.4)
  assert.ok(outerRadiiRad.every((r) => Math.abs(r - (R + pad)) < 0.25), 'radiated outer ring must have constant radius R+pad');
  const maxRul = Math.max(...outerRadiiRul);
  assert.ok(maxRul > R + pad + 5, `ruled outer ring must extend to rectangular mold block corners (got maxR=${maxRul})`);

  // 3. Full mold tooling split with +X side core: exact cylindrical pocket volume & zero slider interference
  const split = buildMoldToolingSplit({
    id: 'cyl_mold',
    part: cyl,
    pullDirection: [0, 0, 1],
    moldBlockPaddingMM: 15,
    moldBlockMarginZMM: 10,
    sideCoreDirections: [[1, 0, 0]],
  });

  assert.equal(split.strictValid.cavity, true);
  assert.equal(split.strictValid.core, true);
  assert.equal(split.strictValid.sideCores, true);

  const v = split.volumesMM3;
  const totalPocket = v.cavityPocket + v.corePocket;
  assert.ok(
    Math.abs(totalPocket - exactVol) / exactVol < 1e-3,
    `cylindrical pocket ${totalPocket} must match exact pi*R^2*H=${exactVol} (not AABB 18000)`,
  );
  assert.ok(Math.abs(v.cavityPocket - exactVol * 0.5) / exactVol < 1e-3);
  assert.ok(Math.abs(v.corePocket - exactVol * 0.5) / exactVol < 1e-3);

  const sideVol = split.sideCoreSolids.reduce((acc, sc) => acc + sc.volumeMM3, 0);
  assert.ok(sideVol > 0);
  const conserved = v.cavitySolid + v.coreSolid + sideVol + v.cavityPocket + v.corePocket;
  assert.ok(Math.abs(conserved - v.moldBlockTotal) < 1e-2, `conservation: ${conserved} vs ${v.moldBlockTotal}`);

  // Zero spatial overlap between slider and cavity/core/part
  const scSolid = split.sideCoreSolids[0].solid;
  assert.ok(intersectionVolume(scSolid, split.cavitySolid) < 1e-3, 'slider must not interfere with cavitySolid');
  assert.ok(intersectionVolume(scSolid, split.coreSolid) < 1e-3, 'slider must not interfere with coreSolid');
  assert.ok(intersectionVolume(scSolid, cyl) < 1e-3, 'slider must not interfere with part');
});

test('#3715 [2]: hollow 40x30x20 housing subtracts exact shell volume (with interior core steel) and no-override box keeps both halves non-empty', () => {
  // 40x30x20 hollow housing with 2 mm wall (floor 2 mm, open top at z = 20): exact volume = 24000 - 36*26*18 = 7152 mm³
  const outer = makeBox('h_out', -20, 20, -15, 15, 0, 20);
  const inner = makeBox('h_in', -18, 18, -13, 13, 2, 22);
  const housing = booleanAnalytic(outer, inner, 'difference', { id: 'hollow_housing' });
  const exactHousingVol = brepMassProperties(housing, 1).volume;
  assert.ok(Math.abs(exactHousingVol - 7152) < 1e-3);

  const split = buildMoldToolingSplit({
    id: 'housing_split',
    part: housing,
    pullDirection: [0, 0, 1],
    moldBlockPaddingMM: 15,
    moldBlockMarginZMM: 10,
  });
  assert.equal(split.strictValid.cavity, true);
  assert.equal(split.strictValid.core, true);

  const v = split.volumesMM3;
  const totalPocket = v.cavityPocket + v.corePocket;
  assert.ok(
    Math.abs(totalPocket - exactHousingVol) < 1e-2,
    `hollow housing pocket ${totalPocket} must match exact shell volume ${exactHousingVol} (not AABB 24000)`,
  );
  assert.ok(Math.abs(v.cavitySolid + v.coreSolid + totalPocket - v.moldBlockTotal) < 1e-2);

  // Box without partingZOverride must NOT pick z = maxW (cavityPocket == 0); both pockets must be positive!
  const plainBox = makeBox('plain_box', -20, 20, -15, 15, 0, 20);
  const boxSplit = buildMoldToolingSplit({ part: plainBox });
  assert.ok(Math.abs(boxSplit.partingLine.partingZ - 10) < 1e-6);
  assert.ok(Math.abs(boxSplit.volumesMM3.cavityPocket - 12000) < 1e-2);
  assert.ok(Math.abs(boxSplit.volumesMM3.corePocket - 12000) < 1e-2);
  assert.equal(boxSplit.strictValid.cavity, true);
  assert.equal(boxSplit.strictValid.core, true);
});

test('#3715 [3]: circular through-hole shut-off sheet matches exact circular boundary (area pi*R^2, not AABB 4*R^2)', () => {
  const holeR = 5;
  const plateWithHole = extrudeProfileWithHoles({
    id: 'plate_with_circ_hole',
    height: 12,
    outer: [
      { kind: 'line', start: [-20, -15] },
      { kind: 'line', start: [20, -15] },
      { kind: 'line', start: [20, 15] },
      { kind: 'line', start: [-20, 15] },
    ],
    holes: [[
      { kind: 'arc', start: [holeR, 0], end: [-holeR, 0], center: [0, 0], direction: 'cw' },
      { kind: 'arc', start: [-holeR, 0], end: [holeR, 0], center: [0, 0], direction: 'cw' },
    ]],
  });

  const ps = buildMoldPartingAndShutOffs(plateWithHole, [0, 0, 1], 15, 'radiated');
  assert.ok(ps.shutOffs.length >= 2, `expected top & bottom circular hole shut-offs, got ${ps.shutOffs.length}`);
  const exactCircleArea = Math.PI * holeR * holeR; // 78.5398 mm² (NOT 100 mm²!)
  for (const so of ps.shutOffs) {
    assert.equal(checkBrep(so.sheet, { strict: true }).valid, true, `${so.id} must pass strict checkBrep`);
    assert.ok(
      Math.abs(so.areaMM2 - exactCircleArea) / exactCircleArea < 2e-3,
      `${so.id}: expected circular area ${exactCircleArea.toFixed(3)}, got ${so.areaMM2.toFixed(3)}`,
    );
    // Must preserve curved NURBS edges (not 4 straight AABB lines)
    assert.ok(so.sheet.edges.some((e) => e.curve.degree > 1), `${so.id} must retain circular NURBS boundary curve`);
  }
});

test('#3715 [4]: ray-visibility undercut classification avoids false positives on open lower flange and catches mid-height undercut pocket + non-interfering slider', () => {
  // Part A: Tall body z in [0, 20] with open lower external mounting flange at z in [0, 2] (avgW = 2 = 0.1 * H < 0.15 * H)
  const coreTower = makeBox('tower', -10, 10, -10, 10, 0, 20);
  const lowerFlange = makeBox('flange', -25, 25, -10, 10, 0, 2);
  const flangedPart = booleanAnalytic(coreTower, lowerFlange, 'union', { id: 'flanged_part' });
  const flangeClasses = classifyMoldFaces(flangedPart, [0, 0, 1], 1.5);
  const flangeUndercuts = flangeClasses.filter((c) => c.category === 'undercut');
  assert.equal(
    flangeUndercuts.length,
    0,
    `open lower external flange must NOT be misclassified as undercut (got ${JSON.stringify(flangeUndercuts)})`,
  );
  // The z=2 top ledge of the external flange must be classified as 'cavity'
  const ledgeFace = flangedPart.faces.find((f) => {
    const g = faceGeometry(f);
    return g?.kind === 'plane' && g.n[2] > 0.9 && Math.abs(g.o[2] - 2) < 0.2;
  });
  assert.ok(ledgeFace, 'expected z=2 open flange ledge face');
  assert.equal(flangeClasses.find((c) => c.faceId === ledgeFace.id)?.category, 'cavity');

  // Part B: 40x30x20 block with mid-height lateral undercut pocket at z in [6, 14] (0.3*H..0.7*H — missed by old 0.15*H heuristic!)
  const block = makeBox('uc_block', -20, 20, -15, 15, 0, 20);
  const midPocket = makeBox('mid_pocket', 8, 22, -6, 6, 6, 14);
  const midUndercutPart = booleanAnalytic(block, midPocket, 'difference', { id: 'mid_undercut_part' });
  const ucClasses = classifyMoldFaces(midUndercutPart, [0, 0, 1], 1.5);
  const ucFaces = ucClasses.filter((c) => c.category === 'undercut');
  assert.ok(ucFaces.length >= 2, `expected both ceiling (z=14) and floor (z=6) of mid-height pocket to be undercut, got ${ucFaces.length}`);

  const split = buildMoldToolingSplit({
    id: 'mid_uc_mold',
    part: midUndercutPart,
    pullDirection: [0, 0, 1],
    moldBlockPaddingMM: 15,
    moldBlockMarginZMM: 10,
    sideCoreDirections: [[1, 0, 0]],
  });
  assert.equal(split.strictValid.cavity, true);
  assert.equal(split.strictValid.core, true);
  assert.equal(split.strictValid.sideCores, true);
  assert.ok(split.sideCoreSolids[0].undercutFaceIds.length >= 2, '+X slider must claim mid-height undercut faces');

  // Zero interference between slider and cavity/core/part + exact total volume conservation
  const sc = split.sideCoreSolids[0].solid;
  assert.ok(intersectionVolume(sc, split.cavitySolid) < 1e-3, 'slider must not overlap cavitySolid');
  assert.ok(intersectionVolume(sc, split.coreSolid) < 1e-3, 'slider must not overlap coreSolid');
  assert.ok(intersectionVolume(sc, midUndercutPart) < 1e-3, 'slider must not overlap part');

  const partVol = brepMassProperties(midUndercutPart, 1).volume;
  const v = split.volumesMM3;
  assert.ok(Math.abs((v.cavityPocket + v.corePocket) - partVol) < 1e-2);
  const conserved = v.cavitySolid + v.coreSolid + split.sideCoreSolids[0].volumeMM3 + v.cavityPocket + v.corePocket;
  assert.ok(Math.abs(conserved - v.moldBlockTotal) < 1e-2, `conservation: ${conserved} vs ${v.moldBlockTotal}`);
});

test('#3715 [5]: non-planar stepped parting line preserves 3D nonPlanarAmplitudeMM > 0 on both extractPartingLine and buildMoldPartingAndShutOffs', () => {
  // Double-frustum with tilted 3D parting belt z(x) = 10 + 0.2*x (minW=8, maxW=12 -> 4 mm Z-amplitude)
  const makeLine = (id, a, b) => ({ kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [a, b], weights: [1, 1] });
  const makeTriOrQuad = (id, p00, p10, p11, p01) => ({
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[p00, p01], [p10, p11]],
    weights: [[1, 1], [1, 1]],
  });
  const p = [
    [-10, -10, 8],
    [10, -10, 12],
    [10, 10, 12],
    [-10, 10, 8],
  ];
  const t = [
    [-6, -6, 18.8],
    [6, -6, 21.2],
    [6, 6, 21.2],
    [-6, 6, 18.8],
  ];
  const b = [
    [-6, -6, -1.2],
    [6, -6, 1.2],
    [6, 6, 1.2],
    [-6, 6, -1.2],
  ];
  const vertices = [
    ...p.map((pt, i) => ({ id: `p${i}`, point: pt })),
    ...t.map((pt, i) => ({ id: `t${i}`, point: pt })),
    ...b.map((pt, i) => ({ id: `b${i}`, point: pt })),
  ];
  const edges = [];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    edges.push({ id: `ep${i}`, vertices: [`p${i}`, `p${j}`], curve: makeLine(`cp${i}`, p[i], p[j]) });
    edges.push({ id: `et${i}`, vertices: [`t${i}`, `t${j}`], curve: makeLine(`ct${i}`, t[i], t[j]) });
    edges.push({ id: `eb${i}`, vertices: [`b${i}`, `b${j}`], curve: makeLine(`cb${i}`, b[i], b[j]) });
    edges.push({ id: `eu${i}`, vertices: [`p${i}`, `t${i}`], curve: makeLine(`cu${i}`, p[i], t[i]) });
    edges.push({ id: `ed${i}`, vertices: [`b${i}`, `p${i}`], curve: makeLine(`cd${i}`, b[i], p[i]) });
  }
  const faces = [
    // Top (+Z cavity)
    {
      id: 'f_top',
      surface: makeTriOrQuad('s_top', t[0], t[1], t[2], t[3]),
      sense: 'forward',
      loops: [{ kind: 'outer', uses: [0, 1, 2, 3].map((i) => ({ edge: `et${i}`, sense: 'forward' })) }],
    },
    // Bottom (-Z core)
    {
      id: 'f_bot',
      surface: makeTriOrQuad('s_bot', b[0], b[3], b[2], b[1]),
      sense: 'forward',
      loops: [{ kind: 'outer', uses: [3, 2, 1, 0].map((i) => ({ edge: `eb${i}`, sense: 'reversed' })) }],
    },
  ];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    // Upper drafted wall (outward normal has +Z component -> cavity)
    faces.push({
      id: `f_up${i}`,
      surface: makeTriOrQuad(`s_up${i}`, p[i], p[j], t[j], t[i]),
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: `ep${i}`, sense: 'forward' },
          { edge: `eu${j}`, sense: 'forward' },
          { edge: `et${i}`, sense: 'reversed' },
          { edge: `eu${i}`, sense: 'reversed' },
        ],
      }],
    });
    // Lower drafted wall (outward normal has -Z component -> core)
    faces.push({
      id: `f_dn${i}`,
      surface: makeTriOrQuad(`s_dn${i}`, b[i], b[j], p[j], p[i]),
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: `eb${i}`, sense: 'forward' },
          { edge: `ed${j}`, sense: 'forward' },
          { edge: `ep${i}`, sense: 'reversed' },
          { edge: `ed${i}`, sense: 'reversed' },
        ],
      }],
    });
  }
  const steppedPart = buildBrep({
    source: { family: 'test-stepped', id: 'nonplanar_parting' },
    vertices,
    edges,
    bodies: [{ id: 'step_body', kind: 'solid', shells: [{ id: 'step_shell', closed: true, faces }] }],
  });
  assert.equal(checkBrep(steppedPart, { strict: true }).valid, true);

  const pl = extractPartingLine(steppedPart, [0, 0, 1], 1.5);
  assert.equal(pl.closed, true);
  assert.ok(
    Math.abs(pl.nonPlanarAmplitudeMM - 4.0) < 1e-6,
    `expected non-planar parting amplitude 4.0 mm, got ${pl.nonPlanarAmplitudeMM}`,
  );

  for (const mode of ['radiated', 'ruled']) {
    const ps = buildMoldPartingAndShutOffs(steppedPart, [0, 0, 1], 15, mode);
    assert.equal(checkBrep(ps.partingSheet, { strict: true }).valid, true, `non-planar ${mode} partingSheet must be strict valid`);
    const zs = ps.partingSheet.vertices.map((v) => v.point[2]);
    const sheetAmp = Math.max(...zs) - Math.min(...zs);
    assert.ok(
      Math.abs(sheetAmp - 4.0) < 1e-6,
      `non-planar ${mode} partingSheet must preserve 4.0 mm Z-variation (got ${sheetAmp})`,
    );
  }
});

test('#3715 [6]: curved cylinder (seam vertices on y=0) with +Y side-core slider detects curved AABB overlap cleanly with zero part/mold interference', () => {
  const R = 15;
  const H = 20;
  const cyl = makeCylinder('cyl_plus_y', R, H);
  // Confirm seam vertices truly lie on y === 0 (reproduces the vertex-only AABB trap)
  assert.ok(cyl.vertices.every((v) => Math.abs(v.point[1]) < 1e-9), 'cylinder seam vertices lie on y=0');

  // Case A: Plain cylinder with +Y slider
  const splitPlain = buildMoldToolingSplit({
    id: 'cyl_plus_y_plain',
    part: cyl,
    pullDirection: [0, 0, 1],
    moldBlockPaddingMM: 15,
    moldBlockMarginZMM: 10,
    sideCoreDirections: [[0, 1, 0]],
  });
  assert.equal(splitPlain.strictValid.cavity, true);
  assert.equal(splitPlain.strictValid.core, true);
  assert.equal(splitPlain.strictValid.sideCores, true);
  const scPlain = splitPlain.sideCoreSolids[0].solid;
  assert.ok(intersectionVolume(scPlain, cyl) < 1e-3, '+Y slider on plain cylinder must not interfere with part');
  assert.ok(intersectionVolume(scPlain, splitPlain.cavitySolid) < 1e-3, '+Y slider must not interfere with cavitySolid');
  assert.ok(intersectionVolume(scPlain, splitPlain.coreSolid) < 1e-3, '+Y slider must not interfere with coreSolid');

  // Case B: Cylinder with a +Y lateral undercut pocket + +Y slider (slider spans curved cylinder wall at y > 0)
  const yPocket = makeBox('cyl_y_pocket', -5, 5, 6, 17, 6, 14);
  const cylWithPocket = booleanAnalytic(cyl, yPocket, 'difference', { id: 'cyl_with_y_pocket' });
  const splitPocket = buildMoldToolingSplit({
    id: 'cyl_plus_y_pocket',
    part: cylWithPocket,
    pullDirection: [0, 0, 1],
    moldBlockPaddingMM: 15,
    moldBlockMarginZMM: 10,
    sideCoreDirections: [[0, 1, 0]],
  });
  assert.equal(splitPocket.strictValid.cavity, true);
  assert.equal(splitPocket.strictValid.core, true);
  assert.equal(splitPocket.strictValid.sideCores, true);
  assert.ok(splitPocket.sideCoreSolids[0].undercutFaceIds.length >= 2, '+Y slider must claim cylinder pocket undercut faces');
  const scPocket = splitPocket.sideCoreSolids[0].solid;
  assert.ok(intersectionVolume(scPocket, cylWithPocket) < 1e-3, '+Y slider must not interfere with cylinder-with-pocket part');
  assert.ok(intersectionVolume(scPocket, splitPocket.cavitySolid) < 1e-3, '+Y slider must not interfere with cavitySolid');
  assert.ok(intersectionVolume(scPocket, splitPocket.coreSolid) < 1e-3, '+Y slider must not interfere with coreSolid');

  const partVol = brepMassProperties(cylWithPocket, 1).volume;
  const v = splitPocket.volumesMM3;
  assert.ok(Math.abs((v.cavityPocket + v.corePocket) - partVol) < 1e-2);
  const conserved = v.cavitySolid + v.coreSolid + splitPocket.sideCoreSolids[0].volumeMM3 + v.cavityPocket + v.corePocket;
  assert.ok(Math.abs(conserved - v.moldBlockTotal) < 1e-2, `conservation: ${conserved} vs ${v.moldBlockTotal}`);
});
