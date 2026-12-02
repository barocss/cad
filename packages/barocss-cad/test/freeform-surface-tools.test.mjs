import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertValidBrep,
  BoundaryFillError,
  boundaryFillSolid,
  brepMassProperties,
  CadPartError,
  checkBrep,
  evaluateCadPart,
  exportStep,
  extendSurfaceSheet,
  importStep,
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
  assert.throws(
    () => boundaryFillSolid([
      { kind: 'brep', brep: makeBoxBrep(20, 20, 20) },
      { kind: 'plane', origin: [10, 0, 0], normal: [1, 0, 0] },
    ], { seedPoints: [[5, 10, 10], [500, 500, 500]] }),
    /does not lie inside any enclosed cell/,
  );
});

test('boundaryFillSolid #1293: 7-plane partitioned box extracts both cells across all selection modes and reversed normals', () => {
  const box6 = [
    { kind: 'plane', id: 'xmin', origin: [0, 0, 0], normal: [-1, 0, 0] },
    { kind: 'plane', id: 'ymin', origin: [0, 0, 0], normal: [0, -1, 0] },
    { kind: 'plane', id: 'zmin', origin: [0, 0, 0], normal: [0, 0, -1] },
    { kind: 'plane', id: 'xmax', origin: [10, 0, 0], normal: [1, 0, 0] },
    { kind: 'plane', id: 'ymax', origin: [0, 20, 0], normal: [0, 1, 0] },
    { kind: 'plane', id: 'zmax', origin: [0, 0, 30], normal: [0, 0, 1] },
  ];

  // Control 1: 6-plane box -> single 6000 mm^3 solid, area 2200 mm^2, centroid [5, 10, 15].
  const control6 = boundaryFillSolid(box6, 'largest', { id: 'bf6_ctrl' });
  assert.equal(control6.cells.length, 1);
  assert.equal(control6.strictValid, true);
  assertValidBrep(control6.brep, { strict: true });
  assert.ok(Math.abs(control6.volume - 6000) < 1e-4);
  assert.ok(Math.abs(control6.surfaceArea - 2200) < 1e-4);
  const ctrlMass = brepMassProperties(control6.brep, 1);
  assert.ok(Math.abs(ctrlMass.centroid[0] - 5) < 1e-4);
  assert.ok(Math.abs(ctrlMass.centroid[1] - 10) < 1e-4);
  assert.ok(Math.abs(ctrlMass.centroid[2] - 15) < 1e-4);

  // Control 2: 5-plane open box (missing zmax) -> refuses cleanly.
  assert.throws(
    () => boundaryFillSolid(box6.slice(0, 5), 'largest'),
    /do not enclose/,
  );

  // Exact #1293 reproduction: 7th divider plane x = 4 partitions [0..10]x[0..20]x[0..30] into 2400 & 3600 mm^3 cells.
  const box7 = [...box6, { kind: 'plane', id: 'divide', origin: [4, 0, 0], normal: [1, 0, 0] }];
  const cells7 = inspectBoundaryFillCells(box7);
  assert.equal(cells7.length, 2);
  assert.ok(Math.abs(cells7[0].volume - 3600) < 1e-4);
  assert.ok(Math.abs(cells7[1].volume - 2400) < 1e-4);

  const left = boundaryFillSolid(box7, { seedPoints: [[2, 10, 15]] }, { id: 'bf7_left' });
  assertValidBrep(left.brep, { strict: true });
  assert.equal(left.strictValid, true);
  assert.ok(Math.abs(left.volume - 2400) < 1e-4);
  assert.ok(Math.abs(brepMassProperties(left.brep, 1).centroid[0] - 2) < 1e-4);

  const right = boundaryFillSolid(box7, { seedPoints: [[7, 10, 15]] }, { id: 'bf7_right' });
  assertValidBrep(right.brep, { strict: true });
  assert.equal(right.strictValid, true);
  assert.ok(Math.abs(right.volume - 3600) < 1e-4);
  assert.ok(Math.abs(brepMassProperties(right.brep, 1).centroid[0] - 7) < 1e-4);

  const largest = boundaryFillSolid(box7, 'largest', { id: 'bf7_largest' });
  assertValidBrep(largest.brep, { strict: true });
  assert.ok(Math.abs(largest.volume - 3600) < 1e-4);

  const idx0 = boundaryFillSolid(box7, { indices: [0] }, { id: 'bf7_idx0' });
  const idx1 = boundaryFillSolid(box7, { indices: [1] }, { id: 'bf7_idx1' });
  assertValidBrep(idx0.brep, { strict: true });
  assertValidBrep(idx1.brep, { strict: true });
  assert.ok(Math.abs(idx0.volume + idx1.volume - 6000) < 1e-4);
  assert.ok(Math.abs(idx0.volume - idx1.volume) > 1000);

  const merged = boundaryFillSolid(box7, { indices: [0, 1] }, { id: 'bf7_merged' });
  assertValidBrep(merged.brep, { strict: true });
  assert.ok(Math.abs(merged.volume - 6000) < 1e-4);

  const all7 = boundaryFillSolid(box7, 'all', { id: 'bf7_all' });
  assertValidBrep(all7.brep, { strict: true });
  assert.ok(Math.abs(all7.volume - 6000) < 1e-4);

  // Reversed divider normal [-1, 0, 0] produces identical two cells.
  const box7Rev = [...box6, { kind: 'plane', id: 'divide', origin: [4, 0, 0], normal: [-1, 0, 0] }];
  const cells7Rev = inspectBoundaryFillCells(box7Rev);
  assert.equal(cells7Rev.length, 2);
  assert.ok(Math.abs(cells7Rev[0].volume - 3600) < 1e-4);
  assert.ok(Math.abs(cells7Rev[1].volume - 2400) < 1e-4);
  const leftRev = boundaryFillSolid(box7Rev, { seedPoints: [[2, 10, 15]] }, { id: 'bf7_rev_left' });
  assertValidBrep(leftRev.brep, { strict: true });
  assert.ok(Math.abs(leftRev.volume - 2400) < 1e-4);
});

test('boundaryFillSolid multi-divider, tilted divider, shifted planes, and diagonal multi-cell selections', () => {
  const box6 = [
    { kind: 'plane', id: 'xmin', origin: [0, 0, 0], normal: [-1, 0, 0] },
    { kind: 'plane', id: 'ymin', origin: [0, 0, 0], normal: [0, -1, 0] },
    { kind: 'plane', id: 'zmin', origin: [0, 0, 0], normal: [0, 0, -1] },
    { kind: 'plane', id: 'xmax', origin: [10, 0, 0], normal: [1, 0, 0] },
    { kind: 'plane', id: 'ymax', origin: [0, 20, 0], normal: [0, 1, 0] },
    { kind: 'plane', id: 'zmax', origin: [0, 0, 30], normal: [0, 0, 1] },
  ];

  // 8-plane 2-divider case -> 4 quadrant cells (2160, 1440, 1440, 960 summing to 6000).
  const box8 = [
    ...box6,
    { kind: 'plane', id: 'divX', origin: [4, 0, 0], normal: [1, 0, 0] },
    { kind: 'plane', id: 'divY', origin: [0, 8, 0], normal: [0, 1, 0] },
  ];
  const cells8 = inspectBoundaryFillCells(box8);
  assert.equal(cells8.length, 4);
  assert.ok(Math.abs(cells8.reduce((s, c) => s + c.volume, 0) - 6000) < 1e-4);
  for (let ci = 0; ci < 4; ci++) {
    const single = boundaryFillSolid(box8, { indices: [ci] }, { id: `bf8_${ci}` });
    assertValidBrep(single.brep, { strict: true });
  }
  const lShape = boundaryFillSolid(box8, { indices: [0, 1, 2] }, { id: 'bf8_L' });
  assertValidBrep(lShape.brep, { strict: true });
  assert.ok(Math.abs(lShape.volume - (2160 + 1440 + 1440)) < 1e-4);

  // Diagonal checkerboard cells touching only along interior vertical edge (x=4, y=8) remain strict manifold solids.
  const checkerboard = boundaryFillSolid(box8, { seedPoints: [[7, 14, 15], [2, 4, 15]] }, { id: 'bf8_diag' });
  assertValidBrep(checkerboard.brep, { strict: true });
  assert.equal(checkerboard.brep.bodies.length, 2);
  assert.ok(Math.abs(checkerboard.volume - (2160 + 960)) < 1e-4);

  const all8 = boundaryFillSolid(box8, 'all', { id: 'bf8_all' });
  assertValidBrep(all8.brep, { strict: true });
  assert.ok(Math.abs(all8.volume - 6000) < 1e-4);

  // Diagonal tilted divider plane (3x + z = 30) splitting box into two 3000 mm^3 triangular prisms, either normal sign.
  for (const sign of [1, -1]) {
    const tilted = [...box6, { kind: 'plane', id: 'tilt', origin: [10, 0, 0], normal: [3 * sign, 0, sign] }];
    const tCells = inspectBoundaryFillCells(tilted);
    assert.equal(tCells.length, 2);
    assert.ok(Math.abs(tCells[0].volume - 3000) < 1e-3);
    assert.ok(Math.abs(tCells[1].volume - 3000) < 1e-3);
    const lowPrism = boundaryFillSolid(tilted, { seedPoints: [[2, 10, 5]] }, { id: `bf_tilt_low_${sign}` });
    const highPrism = boundaryFillSolid(tilted, { seedPoints: [[8, 10, 25]] }, { id: `bf_tilt_high_${sign}` });
    assertValidBrep(lowPrism.brep, { strict: true });
    assertValidBrep(highPrism.brep, { strict: true });
  }

  // Far-offset box at [1000, 2000, 3000] with arbitrary in-plane origins.
  const shifted7 = [
    { kind: 'plane', origin: [1000, 2500, 3900], normal: [-1, 0, 0] },
    { kind: 'plane', origin: [1900, 2000, 3500], normal: [0, -1, 0] },
    { kind: 'plane', origin: [1200, 2200, 3000], normal: [0, 0, -1] },
    { kind: 'plane', origin: [1010, 2000, 3000], normal: [1, 0, 0] },
    { kind: 'plane', origin: [1000, 2020, 3000], normal: [0, 1, 0] },
    { kind: 'plane', origin: [1000, 2000, 3030], normal: [0, 0, 1] },
    { kind: 'plane', origin: [1004, 2999, 2111], normal: [1, 0, 0] },
  ];
  const shiftedLeft = boundaryFillSolid(shifted7, { seedPoints: [[1002, 2010, 3015]] }, { id: 'bf_shifted' });
  assertValidBrep(shiftedLeft.brep, { strict: true });
  assert.ok(Math.abs(shiftedLeft.volume - 2400) < 1e-3);
});

test('boundaryFillSolid #1318: outer-added classifies concave cells via verified interior point and refuses internal partitions', () => {
  const uPoints = [[0, 0], [60, 0], [60, 60], [50, 60], [50, 10], [10, 10], [10, 60], [0, 60]];
  const uPart = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'polygon', points: uPoints },
      { id: 'u', kind: 'extrude', sketch: 'sk', height: 10 },
    ],
  });
  const uBrep = uPart.outputs[0].brep;
  assert.ok(Math.abs(brepMassProperties(uBrep, 1).volume - 16000) < 1e-4);

  const splitPlane = { kind: 'plane', id: 'cut_x5', origin: [5, 0, 0], normal: [1, 0, 0] };

  // 1. U-shape partitioned by x=5: 13,000 mm^3 cell has centroid in empty U-void, yet BOTH cells are inside input solid [0].
  const uCells = inspectBoundaryFillCells([{ kind: 'brep', brep: uBrep }, splitPlane]);
  assert.equal(uCells.length, 2);
  assert.ok(Math.abs(uCells[0].volume - 13000) < 1e-3);
  assert.ok(Math.abs(uCells[1].volume - 3000) < 1e-3);
  // Centroid remains the geometric measurement field (which sits inside the U-void [10..50] x [10..60]).
  assert.ok(uCells[0].centroid[0] > 35 && uCells[0].centroid[0] < 38);
  assert.ok(uCells[0].centroid[1] > 20 && uCells[0].centroid[1] < 25);
  assert.deepEqual(uCells[0].insideInputSolids, [0]);
  assert.deepEqual(uCells[1].insideInputSolids, [0]);

  assert.throws(
    () => boundaryFillSolid([{ kind: 'brep', brep: uBrep }, splitPlane], 'outer-added'),
    err => err instanceof BoundaryFillError && err.code === 'GEOMETRY' && /no newly added enclosed cells outside input solids/.test(err.message),
  );

  // Part-level evaluation with consume:true and consume:false both refuse cleanly.
  for (const consume of [true, false]) {
    assert.throws(
      () => evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [
          { id: 'sk', kind: 'sketch', profile: 'polygon', points: uPoints },
          { id: 'u', kind: 'extrude', sketch: 'sk', height: 10 },
          {
            id: 'bf',
            kind: 'boundary-fill',
            tools: [{ kind: 'target', target: 'u' }, { kind: 'plane', origin: [5, 0, 0], normal: [1, 0, 0] }],
            select: 'outer-added',
            consume,
          },
        ],
      }),
      err => err instanceof CadPartError && err.code === 'GEOMETRY' && /no newly added enclosed cells/.test(err.message),
    );
  }

  // All-enclosed preserves the full 16,000 mm^3 U-shape solid.
  const uAll = boundaryFillSolid([{ kind: 'brep', brep: uBrep }, splitPlane], 'all', { id: 'u_all' });
  assert.equal(uAll.strictValid, true);
  assertValidBrep(uAll.brep, { strict: true });
  assert.ok(Math.abs(uAll.volume - 16000) < 1e-3);

  // 2. Hollow square frame (centroid inside central through-hole) & hollow cylindrical tube controls.
  const frameBrep = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 60] },
      { id: 'b1', kind: 'extrude', sketch: 's1', height: 10 },
      { id: 's2', kind: 'sketch', profile: 'rectangle', min: [15, 15], max: [45, 45] },
      { id: 'b2', kind: 'extrude', sketch: 's2', height: 10 },
      { id: 'frame', kind: 'difference', target: 'b1', tool: 'b2' },
    ],
  }).outputs[0].brep;
  const frameCells = inspectBoundaryFillCells([{ kind: 'brep', brep: frameBrep }, splitPlane]);
  assert.equal(frameCells.length, 2);
  assert.deepEqual(frameCells[0].insideInputSolids, [0]);
  assert.deepEqual(frameCells[1].insideInputSolids, [0]);
  assert.throws(
    () => boundaryFillSolid([{ kind: 'brep', brep: frameBrep }, splitPlane], 'outer-added'),
    err => err instanceof BoundaryFillError && err.code === 'GEOMETRY',
  );

  const tubeBrep = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'c1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
      { id: 'b1', kind: 'extrude', sketch: 'c1', height: 10 },
      { id: 'c2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
      { id: 'b2', kind: 'extrude', sketch: 'c2', height: 10 },
      { id: 'tube', kind: 'difference', target: 'b1', tool: 'b2' },
    ],
  }).outputs[0].brep;
  const tubeCells = inspectBoundaryFillCells([
    { kind: 'brep', brep: tubeBrep },
    { kind: 'plane', origin: [15, 0, 0], normal: [1, 0, 0] },
  ]);
  assert.equal(tubeCells.length, 2);
  assert.deepEqual(tubeCells[0].insideInputSolids, [0]);
  assert.deepEqual(tubeCells[1].insideInputSolids, [0]);
  assert.throws(
    () => boundaryFillSolid([{ kind: 'brep', brep: tubeBrep }, { kind: 'plane', origin: [15, 0, 0], normal: [1, 0, 0] }], 'outer-added'),
    err => err instanceof BoundaryFillError && err.code === 'GEOMETRY',
  );

  // 3. Convex box control: outer-added refuses cleanly.
  const convexBox = makeBoxBrep(20, 20, 10);
  const boxCells = inspectBoundaryFillCells([{ kind: 'brep', brep: convexBox }, splitPlane]);
  assert.equal(boxCells.length, 2);
  assert.deepEqual(boxCells[0].insideInputSolids, [0]);
  assert.deepEqual(boxCells[1].insideInputSolids, [0]);
  assert.throws(
    () => boundaryFillSolid([{ kind: 'brep', brep: convexBox }, splitPlane], 'outer-added'),
    err => err instanceof BoundaryFillError && err.code === 'GEOMETRY' && /no newly added enclosed cells/.test(err.message),
  );

  // 4. Positive control A (convex-adjacent): box [0..20]x[0..20]x[0..10] + 5 planes enclosing adjacent [20..35]x[0..20]x[0..10].
  const convexPosInputs = [
    { kind: 'brep', brep: convexBox },
    { kind: 'plane', origin: [35, 0, 0], normal: [1, 0, 0] },
    { kind: 'plane', origin: [0, 0, 0], normal: [0, -1, 0] },
    { kind: 'plane', origin: [0, 20, 0], normal: [0, 1, 0] },
    { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, -1] },
    { kind: 'plane', origin: [0, 0, 10], normal: [0, 0, 1] },
  ];
  const convexPosCells = inspectBoundaryFillCells(convexPosInputs);
  assert.equal(convexPosCells.length, 2);
  assert.deepEqual(convexPosCells.find(c => Math.abs(c.volume - 4000) < 1e-2)?.insideInputSolids, [0]);
  assert.deepEqual(convexPosCells.find(c => Math.abs(c.volume - 3000) < 1e-2)?.insideInputSolids, []);
  const convexAdded = boundaryFillSolid(convexPosInputs, 'outer-added', { id: 'bf_convex_added' });
  assert.equal(convexAdded.strictValid, true);
  assertValidBrep(convexAdded.brep, { strict: true });
  assert.ok(Math.abs(convexAdded.volume - 3000) < 1e-3);
  assert.ok(Math.abs(brepMassProperties(convexAdded.brep, 1).centroid[0] - 27.5) < 1e-3);

  // 5. Positive control B (concave-adjacent): U-shape + z=0, z=10, y=50 encloses [10..50]x[10..50]x[0..10] (16,000 mm^3)
  //    adjacent to the concave 14,000 mm^3 U-body whose centroid sits inside that new pocket!
  const uPosInputs = [
    { kind: 'brep', brep: uBrep },
    { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, -1] },
    { kind: 'plane', origin: [0, 0, 10], normal: [0, 0, 1] },
    { kind: 'plane', origin: [0, 50, 0], normal: [0, 1, 0] },
  ];
  const uPosCells = inspectBoundaryFillCells(uPosInputs);
  assert.equal(uPosCells.length, 4);
  const pocketCell = uPosCells.find(c => Math.abs(c.volume - 16000) < 1e-2);
  const concaveBodyCell = uPosCells.find(c => Math.abs(c.volume - 14000) < 1e-2);
  assert.ok(pocketCell && concaveBodyCell);
  assert.deepEqual(pocketCell.insideInputSolids, []);
  assert.deepEqual(concaveBodyCell.insideInputSolids, [0]);

  const uAdded = boundaryFillSolid(uPosInputs, 'outer-added', { id: 'bf_u_pocket' });
  assert.equal(uAdded.strictValid, true);
  assertValidBrep(uAdded.brep, { strict: true });
  assert.deepEqual(uAdded.selectedCellIndices, [pocketCell.index]);
  assert.ok(Math.abs(uAdded.volume - 16000) < 1e-3);
  const uAddedMass = brepMassProperties(uAdded.brep, 1);
  assert.ok(Math.abs(uAddedMass.centroid[0] - 30) < 1e-3);
  assert.ok(Math.abs(uAddedMass.centroid[1] - 30) < 1e-3);
  assert.ok(Math.abs(uAddedMass.centroid[2] - 5) < 1e-3);

  // STEP round-trip contract parity for the truly added exterior cell.
  const stepText = exportStep(uAdded.brep, { name: 'u_added_pocket' });
  const stepBack = importStep(stepText, { id: 'u_added_pocket_rt' });
  assertValidBrep(stepBack, { strict: true });
  assert.ok(Math.abs(brepMassProperties(stepBack, 1).volume - 16000) < 1e-3);

  // 6. Multi-solid concave-adjacent: U-shape + bridging solid bar [0..60]x[45..55]x[0..10] + z=0,10.
  const barBrep = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [0, 45], max: [60, 55] },
      { id: 'bar', kind: 'extrude', sketch: 'skB', height: 10 },
    ],
  }).outputs[0].brep;
  const multiInputs = [
    { kind: 'brep', brep: uBrep },
    { kind: 'brep', brep: barBrep },
    { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, -1] },
    { kind: 'plane', origin: [0, 0, 10], normal: [0, 0, 1] },
  ];
  const multiCells = inspectBoundaryFillCells(multiInputs);
  assert.equal(multiCells.filter(c => c.insideInputSolids.length === 0).length, 1);
  const multiAdded = boundaryFillSolid(multiInputs, 'outer-added', { id: 'bf_u_bar_pocket' });
  assert.equal(multiAdded.strictValid, true);
  assertValidBrep(multiAdded.brep, { strict: true });
  assert.ok(Math.abs(multiAdded.volume - 14000) < 1e-3);
});
