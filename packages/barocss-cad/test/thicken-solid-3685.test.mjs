// #3685: thickenSheetBrep — 27-Neighbor Spatial-Hash Welding, OFFSET_FOLDS Curvature/Inversion Guard,
// and Exact Crease/Corner Miter Thickness Preservation.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BrepError,
  brepMassProperties,
  brepSurfaceArea,
  buildBrep,
  buildSketch3DArcCurve,
  checkBrep,
  createPolygonRailCurves,
  evaluateCadPart,
  evaluateSurface,
  extrudeSurfaceSheet,
  lineCurve,
  mergeBreps,
  railRevolve,
  revolveSurfaceSheet,
  ruledSurface,
  tessellateBrep,
} from '../dist/index.js';
import { thickenSheetBrep } from '../dist/brep/thicken-solid.js';

function makeQuadSheet(id, p00, p10, p11, p01) {
  const surf = {
    kind: 'surface',
    id: `${id}_s`,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [p00, p01],
      [p10, p11],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
  return buildBrep({
    source: { family: 'test-sheet', id },
    vertices: [
      { id: `${id}_v0`, point: p00, tolerance: 1e-4 },
      { id: `${id}_v1`, point: p10, tolerance: 1e-4 },
      { id: `${id}_v2`, point: p11, tolerance: 1e-4 },
      { id: `${id}_v3`, point: p01, tolerance: 1e-4 },
    ],
    edges: [
      { id: `${id}_e0`, curve: lineCurve(`${id}_c0`, p00, p10), vertices: [`${id}_v0`, `${id}_v1`], tolerance: 1e-4 },
      { id: `${id}_e1`, curve: lineCurve(`${id}_c1`, p10, p11), vertices: [`${id}_v1`, `${id}_v2`], tolerance: 1e-4 },
      { id: `${id}_e2`, curve: lineCurve(`${id}_c2`, p11, p01), vertices: [`${id}_v2`, `${id}_v3`], tolerance: 1e-4 },
      { id: `${id}_e3`, curve: lineCurve(`${id}_c3`, p01, p00), vertices: [`${id}_v3`, `${id}_v0`], tolerance: 1e-4 },
    ],
    bodies: [{
      id: `${id}_b`,
      kind: 'sheet',
      shells: [{
        id: `${id}_sh`,
        closed: false,
        faces: [{
          id: `${id}_f`,
          surface: surf,
          sense: 'forward',
          loops: [{
            kind: 'outer',
            uses: [
              { edge: `${id}_e0`, sense: 'forward' },
              { edge: `${id}_e1`, sense: 'forward' },
              { edge: `${id}_e2`, sense: 'forward' },
              { edge: `${id}_e3`, sense: 'forward' },
            ],
          }],
        }],
      }],
    }],
    tolerance: 1e-4,
  });
}

test('#3685-1: 27-neighbor spatial welding merges shared sheet vertices straddling (k + 0.5)*weldTol without interior cracks', () => {
  // Two coplanar rectangular faces meeting along x = 10.00005 (= (100000 + 0.5) * 1e-4)
  // offset by +-1e-9 mm so single-cell Math.round(x / 1e-4) placed them in DIFFERENT cells!
  const seamLeft = 10.00005 - 1e-9;
  const seamRight = 10.00005 + 1e-9;
  const leftSheet = makeQuadSheet('q_left', [0, 0, 0], [seamLeft, 0, 0], [seamLeft, 20, 0], [0, 20, 0]);
  const rightSheet = makeQuadSheet('q_right', [seamRight, 0, 0], [40, 0, 0], [40, 20, 0], [seamRight, 20, 0]);
  const sheetBrep = mergeBreps([leftSheet, rightSheet], { family: 'test', id: 'seam_straddle' });

  const solid = thickenSheetBrep({ id: 'seam_straddle_thick', brep: sheetBrep, thickness: 2, side: 'normal' });
  const chk = checkBrep(solid, { strict: true });
  assert.equal(chk.valid, true, `thickened seam-straddling sheet failed strictCheck: ${chk.issues.join('; ')}`);
  assert.equal(solid.shells.length, 1, 'seam must weld into a single closed manifold shell (no split bodies/interior walls)');
  assert.equal(solid.shells[0].closed, true);

  // Exact volume = 40 * 20 * 2 = 1600 mm^3!
  const vol = brepMassProperties(solid, 1).volume;
  assert.ok(Math.abs(vol - 1600) < 1e-3, `expected volume 1600 mm^3, got ${vol}`);

  // Verify NO side-wall face sits vertically along the interior seam x ~ 10.00005!
  const hasInteriorSeamWall = solid.faces.some((f) => {
    const cps = f.surface.controlPoints.flat();
    const xs = cps.map((p) => p[0]);
    const zs = cps.map((p) => p[2]);
    const isVertical = Math.max(...zs) - Math.min(...zs) > 1.0;
    const onSeam = xs.every((x) => Math.abs(x - 10.00005) < 1e-3);
    return isVertical && onSeam;
  });
  assert.equal(hasInteriorSeamWall, false, 'welded seam must produce ZERO spurious interior vertical ribbon walls');
});

test('#3685-2: OFFSET_FOLDS guard rejects inward thickening past cylinder radius while permitting valid offsets', () => {
  const R = 5;
  const H = 20;
  const cylSheet = revolveSurfaceSheet({
    id: 'cyl_r5',
    curves: [lineCurve('m0', [R, 0, 0], [R, 0, H])],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angle: 360,
  }).brep;

  const smallNormal = thickenSheetBrep({ id: 'probe_n', brep: cylSheet, thickness: 1, side: 'normal' });
  const maxRNormal = Math.max(...smallNormal.vertices.map((v) => Math.hypot(v.point[0], v.point[1])));
  const inwardSide = maxRNormal > R + 0.5 ? 'reverse' : 'normal';
  const outwardSide = inwardSide === 'reverse' ? 'normal' : 'reverse';

  // Inward offset >= R = 5 mm MUST throw BrepError('GEOMETRY', ...OFFSET_FOLDS...)!
  for (const badT of [5.0, 5.5, 10.0]) {
    assert.throws(
      () => thickenSheetBrep({ id: `fold_${badT}`, brep: cylSheet, thickness: badT, side: inwardSide }),
      (err) => err instanceof BrepError && err.code === 'GEOMETRY' && err.message.includes('OFFSET_FOLDS'),
      `expected OFFSET_FOLDS for inward thickness ${badT} mm on R=${R} mm cylinder`,
    );
  }
  // Symmetric 'both' offset with t = 12 mm (half-thickness 6 mm > R = 5 mm) MUST ALSO throw OFFSET_FOLDS!
  assert.throws(
    () => thickenSheetBrep({ id: 'fold_both', brep: cylSheet, thickness: 12, side: 'both' }),
    (err) => err instanceof BrepError && err.code === 'GEOMETRY' && err.message.includes('OFFSET_FOLDS'),
  );

  // Small 5 mm L-sheet thickened inward by 10 mm MUST ALSO throw OFFSET_FOLDS!
  const tinyH = makeQuadSheet('tiny_h', [0, 0, 0], [5, 0, 0], [5, 10, 0], [0, 10, 0]);
  const tinyV = makeQuadSheet('tiny_v', [5, 0, -5], [5, 10, -5], [5, 10, 0], [5, 0, 0]);
  const tinyL = mergeBreps([tinyH, tinyV], { family: 'test', id: 'tiny_l' });
  assert.throws(
    () => thickenSheetBrep({ id: 'tiny_l_fold', brep: tinyL, thickness: 10, side: 'reverse' }),
    (err) => err instanceof BrepError && err.code === 'GEOMETRY' && err.message.includes('OFFSET_FOLDS'),
  );

  // Valid inward (t = 2 mm < R = 5 mm) and outward (t = 10 mm) offsets MUST succeed cleanly!
  const validIn = thickenSheetBrep({ id: 'cyl_in_2', brep: cylSheet, thickness: 2, side: inwardSide });
  assert.equal(checkBrep(validIn, { strict: true }).valid, true);
  const expectedInVol = Math.PI * (R * R - (R - 2) * (R - 2)) * H;
  const volIn = brepMassProperties(validIn, 1).volume;
  assert.ok(Math.abs(volIn - expectedInVol) / expectedInVol < 0.03, `inward vol ${volIn} vs expected ${expectedInVol}`);

  const validOut = thickenSheetBrep({ id: 'cyl_out_10', brep: cylSheet, thickness: 10, side: outwardSide });
  assert.equal(checkBrep(validOut, { strict: true }).valid, true);
  const expectedOutVol = Math.PI * ((R + 10) * (R + 10) - R * R) * H;
  const volOut = brepMassProperties(validOut, 1).volume;
  assert.ok(Math.abs(volOut - expectedOutVol) / expectedOutVol < 0.03, `outward vol ${volOut} vs expected ${expectedOutVol}`);
});

test('#3685-3: sharp 90-deg L-sheet crease & 3-face box corner preserve exact perpendicular wall thickness t', () => {
  // 3a) 90-deg L-sheet: horizontal leg x in [0,30], y in [0,20], z=0 (normal +Z)
  //     + vertical leg x=30, y in [0,20], z in [-30,0] (normal +X).
  const legHoriz = makeQuadSheet('l_horiz', [0, 0, 0], [30, 0, 0], [30, 20, 0], [0, 20, 0]);
  const legVert = makeQuadSheet('l_vert', [30, 0, -30], [30, 20, -30], [30, 20, 0], [30, 0, 0]);
  const lSheet = mergeBreps([legHoriz, legVert], { family: 'test', id: 'l_sheet' });

  const t = 10;
  const lSolid = thickenSheetBrep({ id: 'l_thick', brep: lSheet, thickness: t, side: 'normal' });
  const lChk = checkBrep(lSolid, { strict: true });
  assert.equal(lChk.valid, true, `L-sheet thickened solid failed strictCheck: ${lChk.issues.join('; ')}`);

  // Outer miter corner MUST sit at x = 30 + 10 = 40, z = 0 + 10 = 10 (NOT 37.071 / 7.071)!
  const maxX = Math.max(...lSolid.vertices.map((v) => v.point[0]));
  const maxZ = Math.max(...lSolid.vertices.map((v) => v.point[2]));
  assert.ok(Math.abs(maxX - 40) < 1e-4, `expected L-sheet outer maxX = 40 mm, got ${maxX}`);
  assert.ok(Math.abs(maxZ - 10) < 1e-4, `expected L-sheet outer maxZ = 10 mm, got ${maxZ}`);

  // Exact analytical volume = (30*10 + 30*10 + 10*10) * 20 = 14,000 mm^3!
  const lVol = brepMassProperties(lSolid, 1).volume;
  assert.ok(Math.abs(lVol - 14000) / 14000 < 1e-4, `expected exact L-sheet volume 14000 mm^3, got ${lVol}`);

  // Also test side: 'both' (thickness 10 -> +-5 mm on each side): exact volume = (30*10 + 30*10) * 20 = 12,000 mm^3!
  const lBoth = thickenSheetBrep({ id: 'l_thick_both', brep: lSheet, thickness: t, side: 'both' });
  assert.equal(checkBrep(lBoth, { strict: true }).valid, true);
  const lBothVol = brepMassProperties(lBoth, 1).volume;
  assert.ok(Math.abs(lBothVol - 12000) / 12000 < 1e-4, `expected exact L-sheet symmetric volume 12000 mm^3, got ${lBothVol}`);

  // 3b) 3-face corner open-top box ([0,30] x [0,30] x [0,20], all outward normals) thickened outward by t = 5 mm
  const bot = makeQuadSheet('b_bot', [0, 0, 0], [0, 30, 0], [30, 30, 0], [30, 0, 0]);       // normal -Z
  const w0 = makeQuadSheet('b_w0', [0, 0, 0], [30, 0, 0], [30, 0, 20], [0, 0, 20]);        // normal -Y
  const w1 = makeQuadSheet('b_w1', [30, 0, 0], [30, 30, 0], [30, 30, 20], [30, 0, 20]);    // normal +X
  const w2 = makeQuadSheet('b_w2', [30, 30, 0], [0, 30, 0], [0, 30, 20], [30, 30, 20]);    // normal +Y
  const w3 = makeQuadSheet('b_w3', [0, 30, 0], [0, 0, 0], [0, 0, 20], [0, 30, 20]);        // normal -X
  const openBox = mergeBreps([bot, w0, w1, w2, w3], { family: 'test', id: 'open_box' });

  const tb = 5;
  const boxSolid = thickenSheetBrep({ id: 'open_box_thick', brep: openBox, thickness: tb, side: 'normal' });
  const boxChk = checkBrep(boxSolid, { strict: true });
  assert.equal(boxChk.valid, true, `open-box thickened solid failed strictCheck: ${boxChk.issues.join('; ')}`);

  // Outer 3-face box corners MUST reach (-5, -5, -5) and (35, 35, 20) to < 1e-4 mm!
  const bMinX = Math.min(...boxSolid.vertices.map((v) => v.point[0]));
  const bMaxX = Math.max(...boxSolid.vertices.map((v) => v.point[0]));
  const bMinY = Math.min(...boxSolid.vertices.map((v) => v.point[1]));
  const bMaxY = Math.max(...boxSolid.vertices.map((v) => v.point[1]));
  const bMinZ = Math.min(...boxSolid.vertices.map((v) => v.point[2]));
  assert.ok(Math.abs(bMinX - (-5)) < 1e-4 && Math.abs(bMaxX - 35) < 1e-4, `X span [${bMinX}, ${bMaxX}] != [-5, 35]`);
  assert.ok(Math.abs(bMinY - (-5)) < 1e-4 && Math.abs(bMaxY - 35) < 1e-4, `Y span [${bMinY}, ${bMaxY}] != [-5, 35]`);
  assert.ok(Math.abs(bMinZ - (-5)) < 1e-4, `minZ ${bMinZ} != -5`);

  // Exact analytical volume = 40*40*25 - 30*30*20 = 40000 - 18000 = 22,000 mm^3!
  const boxVol = brepMassProperties(boxSolid, 1).volume;
  assert.ok(Math.abs(boxVol - 22000) / 22000 < 1e-4, `expected exact open-box volume 22000 mm^3, got ${boxVol}`);

  // 3c) Smooth curved cylinder keeps exact radial thickness t = 3 mm (no miter overshoot on smooth facets!)
  const smoothCyl = revolveSurfaceSheet({
    id: 'smooth_cyl_r20',
    curves: [lineCurve('mc0', [20, 0, 0], [20, 0, 20])],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angle: 360,
  }).brep;
  const probe = thickenSheetBrep({ id: 'probe_c20', brep: smoothCyl, thickness: 1, side: 'normal' });
  const outSide = Math.max(...probe.vertices.map((v) => Math.hypot(v.point[0], v.point[1]))) > 20.5 ? 'normal' : 'reverse';
  const cylThick = thickenSheetBrep({ id: 'cyl_r20_t3', brep: smoothCyl, thickness: 3, side: outSide });
  assert.equal(checkBrep(cylThick, { strict: true }).valid, true);
  const maxR = Math.max(...cylThick.vertices.map((v) => Math.hypot(v.point[0], v.point[1])));
  assert.ok(Math.abs(maxR - 23) < 0.05, `expected smooth cylinder outer radius 23.0 mm, got ${maxR}`);
});

test('#5451: ruledSurface on open arc (R=29.11 mm, L=25 mm, 15 deg, miter) keeps exact cone profile and thickens cleanly in normal/reverse/both directions', () => {
  const R = 29.11;
  const sweep = 72.3 / R;
  const rInnerExpected = R - 25 * Math.cos((15 * Math.PI) / 180);

  for (const cw of [true, false]) {
    const pStart = cw ? [R * Math.cos(sweep), R * Math.sin(sweep), 0] : [R, 0, 0];
    const pMid = [R * Math.cos(sweep / 2), R * Math.sin(sweep / 2), 0];
    const pEnd = cw ? [R, 0, 0] : [R * Math.cos(sweep), R * Math.sin(sweep), 0];
    const arc = buildSketch3DArcCurve({ id: `arc_${cw ? 'cw' : 'ccw'}`, startPoint: pStart, midPoint: pMid, endPoint: pEnd });
    const ext = extrudeSurfaceSheet({ curves: [arc], axis: [0, 0, 1], distance: 20 });
    const topEdge = ext.brep.edges.find((e) => e.curve.controlPoints.every((p) => Math.abs(p[2] - 20) < 1e-3));
    assert.ok(topEdge, 'top arc edge should exist');

    const ruled = ruledSurface({
      chain: { brep: ext.brep, edges: [topEdge.name || topEdge.id] },
      directionMode: 'normal',
      length: 25,
      draftAngle: 15,
      cornerMode: 'miter',
    });
    assert.equal(checkBrep(ruled.brep, { strict: true }).valid, true);

    // Exact cone check: unmitered ends must not distort the interior companion curve!
    const expectedTopR = cw ? rInnerExpected : R + 25 * Math.cos((15 * Math.PI) / 180);
    const surf = ruled.brep.faces[0].surface;
    for (let i = 0; i <= 16; i++) {
      const p = evaluateSurface(surf, i / 16, 1);
      const r = Math.hypot(p[0], p[1]);
      assert.ok(Math.abs(r - expectedTopR) < 1e-5, `cw=${cw} u=${i / 16} top radius ${r} != ${expectedTopR}`);
    }

    const sheetArea = brepSurfaceArea(ruled.brep);
    for (const side of ['normal', 'reverse', 'both']) {
      for (const thickness of [2.0, 2.5]) {
        const solid = thickenSheetBrep({ id: `thick_${cw}_${side}_${thickness}`, brep: ruled.brep, thickness, side });
        const chk = checkBrep(solid, { strict: true });
        assert.equal(chk.valid, true, `cw=${cw} side=${side} t=${thickness} strict check failed: ${chk.issues.join('; ')}`);
        const vol = brepMassProperties(solid, 1).volume;
        const approxVol = sheetArea * thickness;
        assert.ok(Math.abs(vol - approxVol) / approxVol < 0.05, `cw=${cw} side=${side} t=${thickness} vol=${vol} vs ~${approxVol}`);
      }
    }
  }
});

test('thicken sheet target (#5445, #5458): exact analytic/NURBS B-rep on arc, band, L-shape, tube & filletability without mesh downgrade', () => {
  const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  // 1. Open arc surface-extrude (R=19.4, H=50) -> thicken 3 mm: exact B-rep, parent consumed, closed-form volume, filletable.
  const arcFeatures = [
    { id: 'sk', kind: 'sketch', profile: 'loop', closed: false, segments: [{ kind: 'arc', start: [19.4, 0], end: [0, 19.4], center: [0, 0], direction: 'ccw' }] },
    { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 50 },
    { id: 'th', kind: 'thicken', target: 'se', thickness: 3 },
  ];
  const arcSnap = evaluateCadPart(D(arcFeatures));
  assert.equal(arcSnap.outputs.length, 1, 'thicken must consume parent sheet');
  const arcBrep = arcSnap.outputs[0].brep;
  assert.equal(arcBrep.source?.family, 'thicken');
  assert.equal(arcBrep.bodies[0].kind, 'solid');
  assert.equal(arcBrep.faces.length, 6);
  assert.equal(arcBrep.edges.length, 12);
  assert.equal(checkBrep(arcBrep, { strict: true }).valid, true);
  const expectedArcVol = (Math.PI / 4) * ((19.4 + 3) ** 2 - 19.4 ** 2) * 50;
  assert.ok(Math.abs(brepMassProperties(arcBrep, 1).volume - expectedArcVol) / expectedArcVol < 1e-6);

  // Downstream fillet R1 mm succeeds on the thickened arc solid.
  const filSnap = evaluateCadPart(D([...arcFeatures, { id: 'fil', kind: 'fillet', target: 'th', edges: ['th.normal|th.side0'], radius: 1 }]));
  assert.equal(checkBrep(filSnap.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(filSnap.outputs[0].brep.faces.length, 7);

  // Inward OFFSET_FOLDS refusal propagates cleanly (never falls back to mesh).
  assert.throws(
    () => evaluateCadPart(D([
      { id: 'sk', kind: 'sketch', profile: 'loop', closed: false, segments: [{ kind: 'arc', start: [10, 0], end: [0, 10], center: [0, 0], direction: 'ccw' }] },
      { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 20 },
      { id: 'th', kind: 'thicken', target: 'se', thickness: 12, side: 'reverse' },
    ])),
    /OFFSET_FOLDS/i,
  );

  // 2. Non-convex L-shape planar patch -> thicken 5 mm: exact 8-face B-rep solid with exact volume.
  const lSnap = evaluateCadPart(D([
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [40, 0], [40, 10], [10, 10], [10, 30], [0, 30]] },
    { id: 'sp', kind: 'surface-patch', sketch: 'sk' },
    { id: 'th', kind: 'thicken', target: 'sp', thickness: 5 },
  ]));
  const lBrep = lSnap.outputs[0].brep;
  assert.equal(lBrep.source?.family, 'thicken');
  assert.equal(lBrep.faces.length, 8);
  assert.equal(checkBrep(lBrep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(lBrep, 1).volume - 3000) < 1e-6);

  // 3. Closed circle tube (R=20, H=30) -> thicken 3 mm: exact hollow tube volume.
  const tubeSnap = evaluateCadPart(D([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
    { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 30 },
    { id: 'th', kind: 'thicken', target: 'se', thickness: 3 },
  ]));
  const tubeBrep = tubeSnap.outputs[0].brep;
  assert.equal(tubeBrep.source?.family, 'thicken');
  assert.equal(checkBrep(tubeBrep, { strict: true }).valid, true);
  const expectedTubeVol = Math.PI * (23 ** 2 - 20 ** 2) * 30;
  assert.ok(Math.abs(brepMassProperties(tubeBrep, 1).volume - expectedTubeVol) / expectedTubeVol < 1e-6);

  // 4. Band surface (ΔZ=25 mm) + thicken 2 mm keeps clean non-mesh B-rep & supports fillet on outer edges (#5458).
  const bandBase = [
    { id: 'sk1', kind: 'sketch', profile: 'loop', closed: false, segments: [{ kind: 'arc', start: [20, 0], end: [0, 20], center: [0, 0], direction: 'ccw' }] },
    { id: 'se1', kind: 'surface-extrude', sketch: 'sk1', distance: 15 },
    { id: 'sk2', kind: 'sketch', plane: { origin: [0, 0, 25], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'loop', closed: false, segments: [{ kind: 'arc', start: [20, 0], end: [0, 20], center: [0, 0], direction: 'ccw' }] },
    { id: 'se2', kind: 'surface-extrude', sketch: 'sk2', distance: 15 },
  ];
  const probe = evaluateCadPart(D(bandBase));
  const topE1 = probe.outputs[0].brep.edges.filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 15) < 1e-3)).map(e => e.name);
  const botE2 = probe.outputs[1].brep.edges.filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 25) < 1e-3)).map(e => e.name);
  const bandThFeatures = [
    ...bandBase,
    { id: 'band', kind: 'band-surface', a: { target: 'se1', edges: topE1 }, b: { target: 'se2', edges: botE2 } },
    { id: 'th', kind: 'thicken', target: 'band', thickness: 2 },
  ];
  const bandTh = evaluateCadPart(D(bandThFeatures)).outputs.find(o => o.id === 'th').brep;
  assert.equal(bandTh.source?.family, 'thicken');
  assert.equal(bandTh.faces.length, 6);
  assert.equal(bandTh.edges.length, 12);
  assert.equal(checkBrep(bandTh, { strict: true }).valid, true);

  const bandFil = evaluateCadPart(D([...bandThFeatures, { id: 'fil', kind: 'fillet', target: 'th', edges: ['th.normal|th.side0'], radius: 0.8 }])).outputs.find(o => o.id === 'fil').brep;
  assert.equal(checkBrep(bandFil, { strict: true }).valid, true);

  // 5. Sharp C0 crease open box shroud cleanly falls back to crease-mitered mesh with valid positive volume.
  const boxTh = evaluateCadPart(D([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 20 },
    { id: 'th', kind: 'thicken', target: 'se', thickness: 2 },
  ])).outputs[0].brep;
  assert.equal(boxTh.source?.family, 'mesh');
  assert.equal(checkBrep(boxTh, { strict: true }).valid, true);
  assert.ok(brepMassProperties(boxTh, 1).volume > 5000);
});

test('#5337: thickenSheetBrep blocks extreme 100 mm self-intersecting offsets on curved NURBS and creased zig-zag sheets with OFFSET_FOLDS', () => {
  // 1. Curved NURBS extruded S-spline sheet directly through thickenSheetBrep must refuse 100 mm via thickenFoldCheck.
  const splineCurve = {
    kind: 'curve',
    id: 's_spline',
    degree: 3,
    knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
    controlPoints: [[0, 0, 0], [8, 0, 10], [18, 0, -2], [30, 0, 8], [40, 0, 0]],
    weights: [1, 1, 1, 1, 1],
  };
  const splineSheet = extrudeSurfaceSheet({ curves: [splineCurve], axis: [0, 1, 0], distance: 20 }).brep;
  for (const side of ['normal', 'reverse', 'both']) {
    assert.throws(
      () => thickenSheetBrep({ id: `spline_${side}`, brep: splineSheet, thickness: 100, side }),
      (err) => err instanceof BrepError && err.code === 'GEOMETRY' && /OFFSET_FOLDS/.test(err.message),
      `expected OFFSET_FOLDS on curved NURBS sheet for side=${side} at t=100 mm`,
    );
  }

  // 2. Multi-face creased U-channel sheet (10 x 20 x 10 mm) at t=100 mm must refuse inward/both OFFSET_FOLDS,
  // while t=1 mm still produces a strictly valid closed solid with exact positive volume.
  const uSheet = extrudeSurfaceSheet({
    curves: [
      lineCurve('u0', [0, 0, 10], [0, 0, 0]),
      lineCurve('u1', [0, 0, 0], [10, 0, 0]),
      lineCurve('u2', [10, 0, 0], [10, 0, 10]),
    ],
    axis: [0, 1, 0],
    distance: 20,
  }).brep;
  // Determine which side offsets inward (smaller X span at t=1 mm).
  const probeU = thickenSheetBrep({ id: 'u_probe', brep: uSheet, thickness: 1, side: 'normal' });
  const maxXU = Math.max(...probeU.vertices.map(v => v.point[0]));
  const inwardU = maxXU > 10.5 ? 'reverse' : 'normal';
  for (const side of [inwardU, 'both']) {
    assert.throws(
      () => thickenSheetBrep({ id: `u_${side}`, brep: uSheet, thickness: 100, side }),
      (err) => err instanceof BrepError && err.code === 'GEOMETRY' && /OFFSET_FOLDS/.test(err.message),
      `expected OFFSET_FOLDS on creased U-channel for side=${side} at t=100 mm`,
    );
  }
  assert.equal(checkBrep(probeU, { strict: true }).valid, true);
  assert.ok(brepMassProperties(probeU, 1).volume > 500);
});

test('#5465: multi-facet C0 hexagonal pyramid apex (>3 normal clusters) thickens symmetrically on-axis with exact analytical apex offset', () => {
  const R = 20, H = 20, t = 2;
  const hexPts = Array.from({ length: 6 }, (_, i) => {
    const a = (i * Math.PI) / 3;
    return [R * Math.cos(a), R * Math.sin(a), 0];
  });
  const hexRail = createPolygonRailCurves(hexPts, { id: 'hex_rail', closed: true });
  const slopeProf = lineCurve('hex_slope', [R, 0, 0], [0, 0, H]);
  const pyrSheet = railRevolve({
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    profileCurve: slopeProf,
    railCurve: hexRail,
    solid: false,
  });
  assert.equal(checkBrep(pyrSheet.brep, { strict: true }).valid, true);

  const th = thickenSheetBrep({ id: 'hex_pyr_th', brep: pyrSheet.brep, thickness: t, side: 'normal' });
  assert.equal(checkBrep(th, { strict: true }).valid, true);
  assert.ok(brepMassProperties(th, 1).volume > 0);

  // Regular hexagon apothem a = R * cos(30°); face normal z-component = a / hypot(a, H).
  // Exact offset of apex along +Z is t / n_z = t * hypot(a, H) / a.
  const apothem = R * Math.cos(Math.PI / 6);
  const expectedApexZ = H + (t * Math.hypot(apothem, H)) / apothem;
  const mesh = tessellateBrep(th);
  let maxZ = -Infinity, apexX = 0, apexY = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    if (mesh.positions[i + 2] > maxZ) {
      maxZ = mesh.positions[i + 2];
      apexX = mesh.positions[i];
      apexY = mesh.positions[i + 1];
    }
  }
  assert.ok(Math.hypot(apexX, apexY) < 1e-6, `hex pyramid apex drifted off-axis: (${apexX}, ${apexY})`);
  assert.ok(Math.abs(maxZ - expectedApexZ) < 1e-3, `apex z=${maxZ.toFixed(4)} vs exact ${expectedApexZ.toFixed(4)}`);
});
