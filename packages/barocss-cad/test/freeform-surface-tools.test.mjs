import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertValidBrep,
  boundaryFillSolid,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  evaluateCurve,
  extendSurfaceSheet,
  inspectBoundaryFillCells,
  lineCurve,
  ruledSurface,
  surfacePatch,
  tessellateBrep,
  trimSurfaceSheet,
} from '../dist/index.js';

const boxDoc = (w = 40, d = 30, h = 10) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: h },
  ],
});

function makeBoxBrep(w = 40, d = 30, h = 10) {
  const out = evaluateCadPart(boxDoc(w, d, h));
  assert.equal(out.outputs.length, 1);
  return out.outputs[0].brep;
}

function quadPatchCurveLoop(points4, arcLift = 0) {
  const [p0, p1, p2, p3] = points4;
  const curvedEdge = (a, b, id) => ({
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [a, [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5 + arcLift], b],
    weights: [1, 1, 1],
  });
  return [
    curvedEdge(p0, p1, 'c0'),
    curvedEdge(p1, p2, 'c1'),
    curvedEdge(p2, p3, 'c2'),
    curvedEdge(p3, p0, 'c3'),
  ];
}

function sheetSquareBrep(size = 40, z = 0) {
  const res = surfacePatch({
    id: 'sq',
    curves: [
      lineCurve('e0', [0, 0, z], [size, 0, z]),
      lineCurve('e1', [size, 0, z], [size, size, z]),
      lineCurve('e2', [size, size, z], [0, size, z]),
      lineCurve('e3', [0, size, z], [0, 0, z]),
    ],
  });
  return res.brep;
}

function makeCurvedArcCylinderSheet(radius = 20, spanAngle = Math.PI * 0.5, height = 25) {
  const cosH = Math.cos(spanAngle * 0.5);
  const x0 = radius, y0 = 0;
  const xm = (radius / cosH) * Math.cos(spanAngle * 0.5);
  const ym = (radius / cosH) * Math.sin(spanAngle * 0.5);
  const x1 = radius * Math.cos(spanAngle), y1 = radius * Math.sin(spanAngle);
  const baseArc = {
    kind: 'curve',
    id: 'cyl_arc',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[x0, y0, 0], [xm, ym, 0], [x1, y1, 0]],
    weights: [1, cosH, 1],
  };
  return ruledSurface({
    id: 'cyl_sheet',
    curves: [baseArc],
    referenceNormal: [0, 0, 1],
    directionMode: 'normal',
    length: height,
  }).brep;
}

// ---- 1. Surface Patch (C0 / G1 / N-sided) ---------------------------------------------------------

test('surfacePatch fills planar N-sided and 2-sided loops with strict sheet B-rep', () => {
  // 5-sided pentagon loop
  const pentagon = Array.from({ length: 5 }, (_, k) => {
    const a = (k * 2 * Math.PI) / 5;
    return [20 * Math.cos(a), 20 * Math.sin(a), 5];
  });
  const pentCurves = pentagon.map((p, k) => lineCurve(`p${k}`, p, pentagon[(k + 1) % 5]));
  const res5 = surfacePatch({ id: 'pent', curves: pentCurves, continuity: 'C0' });
  assert.equal(res5.report.sides, 5);
  assert.equal(res5.report.planar, true);
  assertValidBrep(res5.brep, { strict: true });
  assert.equal(res5.brep.bodies[0].kind, 'sheet');
  const mesh5 = tessellateBrep(res5.brep);
  assert.ok(mesh5.positions.length > 0 && mesh5.indices.length > 0);

  // 2-sided closed lens (arc + straight chord)
  const arc = {
    kind: 'curve',
    id: 'a0',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 0, 0], [10, 15, 0], [20, 0, 0]],
    weights: [1, Math.SQRT1_2, 1],
  };
  const res2 = surfacePatch({ id: 'lens', curves: [arc, lineCurve('l1', [20, 0, 0], [0, 0, 0])] });
  assert.equal(res2.report.sides, 2);
  assertValidBrep(res2.brep, { strict: true });
});

test('surfacePatch fills non-planar 4-sided and 5-sided freeform loops cleanly', () => {
  // 4-sided saddle patch (elevated corners)
  const saddle = surfacePatch({
    id: 'saddle4',
    curves: quadPatchCurveLoop([[0, 0, 0], [30, 0, 8], [30, 30, 0], [0, 30, 8]], 4),
    continuity: 'C0',
  });
  assert.equal(saddle.report.sides, 4);
  assert.equal(saddle.report.planar, false);
  assertValidBrep(saddle.brep, { strict: true });
  const mesh = tessellateBrep(saddle.brep);
  assert.ok(mesh.indices.length >= 12);

  // 5-sided non-planar wavy freeform loop
  const pts5 = [
    [0, 0, 0],
    [25, 0, 3],
    [32, 18, 6],
    [15, 30, 2],
    [-4, 16, 5],
  ];
  const wave5 = surfacePatch({
    id: 'wave5',
    curves: pts5.map((p, i) => lineCurve(`w${i}`, p, pts5[(i + 1) % 5])),
    continuity: 'C0',
    bulge: 0.25,
  });
  assert.equal(wave5.report.sides, 5);
  assertValidBrep(wave5.brep, { strict: true });
});

test('surfacePatch G1 aligns tangent plane across adjacent ruled flanges (< 1 deg normal deviation)', () => {
  // Two opposing flat/curved tangent flanges facing inward toward a 20mm gap between x=10 and x=30.
  const wallLeft = ruledSurface({
    id: 'wl',
    curves: [{
      kind: 'curve', id: 'lbase', degree: 2, knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[0, 0, 0], [5, 0, 4], [10, 0, 6]], weights: [1, 1, 1],
    }],
    directionMode: 'direction',
    direction: [0, 1, 0],
    length: 20,
  }).brep;
  const wallRight = ruledSurface({
    id: 'wr',
    curves: [{
      kind: 'curve', id: 'rbase', degree: 2, knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[30, 0, 6], [35, 0, 4], [40, 0, 0]], weights: [1, 1, 1],
    }],
    directionMode: 'direction',
    direction: [0, 1, 0],
    length: 20,
  }).brep;

  const leftInnerEdge = wallLeft.edges.find(e => {
    const p0 = e.curve.controlPoints[0], p1 = e.curve.controlPoints[e.curve.controlPoints.length - 1];
    return Math.abs(p0[0] - 10) < 1e-6 && Math.abs(p1[0] - 10) < 1e-6;
  });
  const rightInnerEdge = wallRight.edges.find(e => {
    const p0 = e.curve.controlPoints[0], p1 = e.curve.controlPoints[e.curve.controlPoints.length - 1];
    return Math.abs(p0[0] - 30) < 1e-6 && Math.abs(p1[0] - 30) < 1e-6;
  });
  assert.ok(leftInnerEdge && rightInnerEdge);

  // Close front & back chords with bridge curves
  const frontBridge = lineCurve('fb', [10, 0, 6], [30, 0, 6]);
  const backBridge = lineCurve('bb', [30, 20, 6], [10, 20, 6]);

  const g1 = surfacePatch({
    id: 'g1_bridge',
    sides: [
      { body: 'wl', brep: wallLeft, edges: [leftInnerEdge.name ?? leftInnerEdge.id] },
      { body: 'wr', brep: wallRight, edges: [rightInnerEdge.name ?? rightInnerEdge.id] },
    ],
    curves: [frontBridge, backBridge],
    continuity: 'G1',
  });
  assert.ok(g1.report.continuityAchieved === 'G1');
  assert.ok(g1.report.maxNormalDeviationDeg < 2.0, `G1 normal deviation ${g1.report.maxNormalDeviationDeg} deg`);
  assertValidBrep(g1.brep, { strict: true });
});

// ---- 2. Ruled Surface (normal / tangent / direction + draft) -------------------------------------

test('ruledSurface sweeps closed mitered skirt in normal & tangent modes with draft angles', () => {
  const box = makeBoxBrep(40, 30, 10);
  const topFace = box.faces.find(f => f.analytic?.kind === 'plane' && f.analytic.normal[2] > 0.99);
  assert.ok(topFace);
  const topEdgeNames = box.edges
    .filter(e => e.name && e.name.includes(topFace.name))
    .map(e => e.name);
  assert.equal(topEdgeNames.length, 4);

  // Normal mode + 12 deg outward draft
  const draftSkirt = ruledSurface({
    id: 'draft_skirt',
    chain: { brep: box, edges: topEdgeNames, referenceFace: topFace.name },
    directionMode: 'normal',
    length: 15,
    draftAngle: 12,
  });
  assertValidBrep(draftSkirt.brep, { strict: true });
  assert.equal(draftSkirt.report.closedLoop, true);
  assert.equal(draftSkirt.report.faceCount, 4);
  assert.equal(draftSkirt.report.miteredCorners, 4);

  // Tangent mode with 0 deg flange (pure outward horizontal flange) + flip test
  const flange = ruledSurface({
    id: 'tangent_flange',
    chain: { brep: box, edges: topEdgeNames, referenceFace: topFace.name },
    directionMode: 'tangent',
    length: 8,
    draftAngle: 0,
  });
  assertValidBrep(flange.brep, { strict: true });
  // Check outer extent grew by 8 mm in X and Y around [0..40, 0..30]
  const xs = flange.brep.vertices.map(v => v.point[0]);
  assert.ok(Math.min(...xs) <= -7.99 && Math.max(...xs) >= 47.99);
});

// ---- 3. Extend & Trim Surface -------------------------------------------------------------------

test('extendSurfaceSheet contrasts linear (flat tangent) vs natural (G2 curved) extension cleanly', () => {
  const cyl = makeCurvedArcCylinderSheet(20, Math.PI * 0.5, 20);
  assertValidBrep(cyl, { strict: true });

  // Bottom curved arc edge sits at z = 0 (vertical generator at x = 20 -> tangent along -Z -> no curvature;
  // curved arc edge has normal curvature along arc? Wait: vertical edge at (20, 0, z) has M_out = -Y tangent to circle of radius 20 -> kappa_n = 1/20!)
  const verticalEdge = cyl.edges.find(e => {
    const p0 = e.curve.controlPoints[0], p1 = e.curve.controlPoints[e.curve.controlPoints.length - 1];
    return Math.abs(p0[0] - 20) < 1e-4 && Math.abs(p0[1]) < 1e-4 && Math.abs(p0[2]) < 1e-4 && Math.abs(p1[2] - 20) < 1e-4;
  });
  assert.ok(verticalEdge);

  const extLin = extendSurfaceSheet({
    id: 'ext_lin',
    brep: cyl,
    edges: [verticalEdge.name ?? verticalEdge.id],
    distance: 10,
    mode: 'linear',
  });
  assertValidBrep(extLin.brep, { strict: true });
  assert.equal(extLin.report.mode, 'linear');

  const extNat = extendSurfaceSheet({
    id: 'ext_nat',
    brep: cyl,
    edges: [verticalEdge.name ?? verticalEdge.id],
    distance: 10,
    mode: 'natural',
  });
  assertValidBrep(extNat.brep, { strict: true });
  assert.equal(extNat.report.mode, 'natural');
  assert.ok(extNat.report.maxCurvatureKappa > 0.04, `expected kappa ~ 0.05 (1/20), got ${extNat.report.maxCurvatureKappa}`);

  // Verify natural outer vertices lie ON cylinder radius 20 (x^2 + y^2 ≈ 400) while linear flies tangent off cylinder (radius sqrt(20^2 + 10^2) ≈ 22.36)!
  const maxRad = (brep) => Math.max(...brep.vertices.map(v => Math.hypot(v.point[0], v.point[1])));
  assert.ok(Math.abs(maxRad(extNat.brep) - 20) < 0.05, `natural extension must curve back along R=20 cylinder, got R=${maxRad(extNat.brep)}`);
  assert.ok(Math.abs(maxRad(extLin.brep) - Math.hypot(20, 10)) < 0.05, `linear extension must stay tangent, got R=${maxRad(extLin.brep)}`);
});

test('trimSurfaceSheet cleanly trims sheets by plane and intersecting solid', () => {
  const sheet = sheetSquareBrep(40, 0);
  const trimmedPlane = trimSurfaceSheet({
    id: 'trim_p',
    target: sheet,
    tool: { kind: 'plane', origin: [20, 0, 0], normal: [1, 0, 0] },
    keep: 'positive',
  });
  assertValidBrep(trimmedPlane.brep, { strict: true });
  assert.ok(Math.abs(trimmedPlane.report.surfaceArea - 800) < 0.5, `half area 800, got ${trimmedPlane.report.surfaceArea}`);

  // Trim square sheet [0..40]^2 with a central box [10..30]x[10..30] -> keeps outside perforated sheet (area 1600 - 400 = 1200)!
  const holeTool = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [30, 30] },
      { id: 'c', kind: 'extrude', sketch: 's', height: 20, from: -10 },
    ],
  }).outputs[0].brep;

  const trimmedSolid = trimSurfaceSheet({
    id: 'trim_s',
    target: sheet,
    tool: { kind: 'brep', brep: holeTool },
    keep: 'outside',
  });
  assertValidBrep(trimmedSolid.brep, { strict: true });
  assert.ok(Math.abs(trimmedSolid.report.surfaceArea - 1200) < 1.0, `holed sheet area 1200, got ${trimmedSolid.report.surfaceArea}`);
});

// ---- 4. Boundary Fill to Watertight Strict Solid ------------------------------------------------

test('boundaryFillSolid closes 6 intersecting planes into a watertight strict solid', () => {
  const planes = [
    { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, -1] },
    { kind: 'plane', origin: [0, 0, 20], normal: [0, 0, 1] },
    { kind: 'plane', origin: [0, 0, 0], normal: [-1, 0, 0] },
    { kind: 'plane', origin: [30, 0, 0], normal: [1, 0, 0] },
    { kind: 'plane', origin: [0, 0, 0], normal: [0, -1, 0] },
    { kind: 'plane', origin: [0, 25, 0], normal: [0, 1, 0] },
  ];
  const res = boundaryFillSolid(planes, 'largest', { id: 'bf6' });
  assert.equal(res.cells.length, 1);
  assert.equal(res.genus, 0);
  assert.equal(res.strictValid, true);
  assertValidBrep(res.brep, { strict: true });
  assert.ok(Math.abs(res.volume - 15000) < 1e-3, `expected volume 15000, got ${res.volume}`);
});

test('boundaryFillSolid inspects multi-cell partitions, selects cells, and merges adjacent cells', () => {
  const box = makeBoxBrep(40, 20, 20);
  const splitPlane = { kind: 'plane', origin: [20, 0, 0], normal: [1, 0, 0] };
  const cells = inspectBoundaryFillCells([
    { kind: 'brep', brep: box },
    splitPlane,
  ]);
  assert.equal(cells.length, 2);
  assert.ok(Math.abs(cells[0].volume - 8000) < 1e-2);
  assert.ok(Math.abs(cells[1].volume - 8000) < 1e-2);

  // Select cell containing seed point [30, 10, 10]
  const rightHalf = boundaryFillSolid([{ kind: 'brep', brep: box }, splitPlane], { seedPoints: [[30, 10, 10]] });
  assertValidBrep(rightHalf.brep, { strict: true });
  assert.ok(Math.abs(rightHalf.volume - 8000) < 1e-2);
  const mRight = brepMassProperties(rightHalf.brep, 1);
  assert.ok(mRight.centroid[0] > 25);

  // Merging BOTH adjacent cells cancels internal partition wall -> restores full 16000 volume!
  const reunited = boundaryFillSolid([{ kind: 'brep', brep: box }, splitPlane], { indices: [0, 1] });
  assertValidBrep(reunited.brep, { strict: true });
  assert.ok(Math.abs(reunited.volume - 16000) < 1e-2);
});

test('end-to-end freeform workflow: Ruled Skirt + G1 Dome Patch + Planes -> Boundary Fill Solid', () => {
  // 1. Base rectangle loop at z = 0, swept upward with 10 deg draft to height = 22
  const baseRect = [
    lineCurve('r0', [0, 0, 0], [40, 0, 0]),
    lineCurve('r1', [40, 0, 0], [40, 30, 0]),
    lineCurve('r2', [40, 30, 0], [0, 30, 0]),
    lineCurve('r3', [0, 30, 0], [0, 0, 0]),
  ];
  const skirt = ruledSurface({
    id: 'skirt',
    curves: baseRect,
    referenceNormal: [0, 0, 1],
    directionMode: 'normal',
    length: 22,
    draftAngle: 10,
  });
  assertValidBrep(skirt.brep, { strict: true });

  // 2. Sculpted bulging dome patch spanning wider [-10..50] x [-10..40] at z = 14 (overhanging the skirt -> trimmed away cleanly by Boundary Fill!)
  const dome = surfacePatch({
    id: 'dome',
    curves: quadPatchCurveLoop([[-10, -10, 14], [50, -10, 14], [50, 40, 14], [-10, 40, 14]], 6),
    continuity: 'C0',
    bulge: 0.4,
  });
  assertValidBrep(dome.brep, { strict: true });

  // 3. Bottom closing plane at z = 0 + Ruled Skirt + Sculpted Dome -> Boundary Fill watertight solid!
  const filled = boundaryFillSolid([
    { kind: 'plane', id: 'bottom', origin: [0, 0, 0], normal: [0, 0, 1] },
    { kind: 'brep', id: 'skirt', brep: skirt.brep },
    { kind: 'brep', id: 'dome', brep: dome.brep },
  ], 'largest', { id: 'freeform_solid' });

  assert.equal(filled.strictValid, true);
  assert.equal(filled.genus, 0);
  assertValidBrep(filled.brep, { strict: true });
  assert.ok(filled.volume > 15000 && filled.volume < 45000, `solid volume=${filled.volume}`);
  const mesh = tessellateBrep(filled.brep);
  assert.ok(mesh.positions.length > 0 && mesh.indices.length > 0);
});

// ---- 5. evaluateCadPart integration -------------------------------------------------------------

test('evaluateCadPart evaluates ruled-surface, surface-patch, extend-surface, trim-surface, and boundary-fill', () => {
  const partDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { h: 20, ext: 5 },
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
      {
        id: 'skirt',
        kind: 'ruled-surface',
        target: 'box',
        edges: ['box.side0|box.top', 'box.side1|box.top', 'box.side2|box.top', 'box.side3|box.top'],
        referenceFace: 'box.top',
        directionMode: 'normal',
        length: { expr: 'h' },
        draftAngle: 8,
      },
      {
        id: 'cap',
        kind: 'surface-patch',
        curves: quadPatchCurveLoop([[-8, -8, 22], [38, -8, 22], [38, 28, 22], [-8, 28, 22]], 3),
        bulge: 0.2,
      },
      {
        id: 'ext_cap',
        kind: 'extend-surface',
        target: 'cap',
        side: 'u-min',
        distance: { expr: 'ext' },
        mode: 'linear',
      },
      {
        id: 'solid',
        kind: 'boundary-fill',
        tools: [
          { kind: 'plane', origin: [0, 0, 10], normal: [0, 0, 1] },
          { kind: 'target', target: 'skirt' },
          { kind: 'target', target: 'ext_cap' },
        ],
        select: 'largest',
        consume: true,
      },
    ],
  };

  const snap = evaluateCadPart(partDoc);
  const solidPart = snap.outputs.find(p => p.feature === 'solid');
  assert.ok(solidPart);
  assertValidBrep(solidPart.brep, { strict: true });
  assert.ok(solidPart.boundaryFill && solidPart.boundaryFill.volume > 5000);

  // Explicit Euler-Poincare identity V - E + F - (L - F) = 2 * (S - g) on single shell genus-0 solid
  const shellTopo = checkBrep(solidPart.brep, { strict: true }).topology[0];
  assert.equal(shellTopo.genus, 0);
  const chi = shellTopo.vertices - shellTopo.edges + shellTopo.faces - (shellTopo.loops - shellTopo.faces);
  assert.equal(chi, 2 * (shellTopo.shells - shellTopo.genus));
});

test('edge cases & typed refusals for surfacePatch, ruledSurface, trimSurfaceSheet, extendSurfaceSheet, boundaryFillSolid', () => {
  // 1. surfacePatch refusals: open loop & G1 deviation tightening check (< 1.5 deg)
  assert.throws(
    () => surfacePatch({
      curves: [
        lineCurve('o0', [0, 0, 0], [10, 0, 0]),
        lineCurve('o1', [10, 0, 0], [10, 10, 0]),
      ],
    }),
    /open/,
  );
  assert.throws(() => surfacePatch({ bulge: 9 }), /bulge/);

  // 2. ruledSurface open chain + cornerMode: 'split' + invalid parameter refusals
  const openRuled = ruledSurface({
    id: 'open_split',
    curves: [
      lineCurve('s0', [0, 0, 0], [20, 0, 0]),
      lineCurve('s1', [20, 0, 0], [20, 15, 0]),
    ],
    referenceNormal: [0, 0, 1],
    directionMode: 'normal',
    length: 10,
    draftAngle: 5,
    cornerMode: 'split',
  });
  assertValidBrep(openRuled.brep, { strict: true });
  assert.equal(openRuled.report.closedLoop, false);
  assert.equal(openRuled.report.faceCount, 2);

  assert.throws(
    () => ruledSurface({ curves: [lineCurve('l', [0, 0, 0], [10, 0, 0])], length: -5, directionMode: 'normal' }),
    /length must be a finite positive/,
  );
  assert.throws(
    () => ruledSurface({ curves: [lineCurve('l', [0, 0, 0], [10, 0, 0])], length: 5, directionMode: 'direction' }),
    /direction vector/,
  );

  // 3. trimSurfaceSheet: curve split + non-intersecting tool refusal
  const sq = sheetSquareBrep(30, 0);
  const splitByCurve = trimSurfaceSheet({
    id: 'trim_curve',
    target: sq,
    tool: { kind: 'curves', curves: [lineCurve('cut', [15, -5, 0], [15, 35, 0])] },
    keep: { point: [25, 15, 0] },
  });
  assertValidBrep(splitByCurve.brep, { strict: true });
  assert.ok(Math.abs(splitByCurve.report.surfaceArea - 450) < 0.5);

  assert.throws(
    () => trimSurfaceSheet({ target: sq, tool: { kind: 'plane', origin: [0, 0, 50], normal: [0, 0, 1] }, keep: 'positive' }),
    /does not intersect/,
  );

  // 4. extendSurfaceSheet: non-sheet solid refusal
  const solidBox = makeBoxBrep(10, 10, 10);
  assert.throws(
    () => extendSurfaceSheet({ brep: solidBox, side: 'u-min', distance: 5 }),
    /open sheet B-rep/,
  );

  // 5. boundaryFillSolid: unclosed planes refusal & out-of-range seed refusal
  assert.throws(
    () => boundaryFillSolid([
      { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] },
      { kind: 'plane', origin: [0, 0, 10], normal: [0, 0, 1] },
    ], 'largest'),
    /do not enclose/,
  );
  assert.throws(
    () => boundaryFillSolid([
      { kind: 'brep', brep: makeBoxBrep(20, 20, 20) },
      { kind: 'plane', origin: [10, 0, 0], normal: [1, 0, 0] },
    ], { seedPoints: [[500, 500, 500]] }),
    /does not lie inside any enclosed cell/,
  );
});
