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
  evaluateSurface,
  extrudeSurfaceSheet,
  lineCurve,
  mergeBreps,
  revolveSurfaceSheet,
  ruledSurface,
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
