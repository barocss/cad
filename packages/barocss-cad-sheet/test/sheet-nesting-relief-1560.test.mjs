// #1560: Sheet Metal Corner Relief Geometry & 2D Laser/CNC Sheet Nesting tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { recommendedCornerReliefSize, generateCornerRelief, applyCornerReliefsToLoop, nestSheetParts2D, lookupMaterialKFactor, simulateBendSequence, exportNestedSheetDxf, exportNestedSheetSvg, registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

const rectPoly = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const lBracketPoly = (w, h, arm) => [[0, 0], [w, 0], [w, arm], [arm, arm], [arm, h], [0, h]];

test('#1560 corner relief generators produce valid geometry for all 5 sheet-metal styles', () => {
  const minSize = recommendedCornerReliefSize(2.0, 3.0);
  assert.equal(minSize, 2.5); // max(2.0, 0.5*(3+2))

  for (const style of ['round', 'square', 'obround', 'tear', 'v-notch']) {
    const r = generateCornerRelief({
      style,
      corner: [10, 10],
      dirIn: [1, 0],
      dirOut: [0, 1],
      thicknessMM: 2.0,
      bendRadiusMM: 2.0,
    });
    assert.equal(r.style, style);
    assert.ok(r.points.length >= 3);
    assert.ok(r.cutLengthMM > 0);
    if (style !== 'tear') {
      assert.ok(r.cutoutAreaMM2 > 0, `${style} removes relief area`);
    }
  }
});

test('#1560 applyCornerReliefsToLoop splices reliefs cleanly into a 2D flat-pattern contour', () => {
  const square = rectPoly(100, 80);
  const res = applyCornerReliefsToLoop(square, [1, 2], {
    style: 'round',
    thicknessMM: 2,
    bendRadiusMM: 2,
    sizeMM: 3,
  });
  assert.equal(res.reliefs.length, 2);
  // Original 4 vertices -> 2 untouched + 2 round reliefs (13 points each) = 28 vertices
  assert.ok(res.loop.length >= 20);
  assert.deepEqual(res.loop[0], [0, 0]);
  assert.deepEqual(res.loop[res.loop.length - 1], [0, 80]);
});

test('#1560 2D nesting interlocks concave L-brackets tighter than bounding-box packing', () => {
  // Two identical 60x60 L-brackets (arm width 20) rotated 0° and 180° interlock inside an 85x85 usable area,
  // whereas bounding-box packing would require 120+ mm in width or height!
  const lShape = lBracketPoly(60, 60, 20);
  const res = nestSheetParts2D(
    [{ id: 'L_bracket', outer: lShape, quantity: 2, rotationAnglesDeg: [0, 180] }],
    { widthMM: 100, heightMM: 100, marginMM: 5, partGapMM: 2, kerfMM: 0.2, gridStepMM: 5 },
  );

  assert.equal(res.sheetCount, 1, 'both L-brackets interlock on a single 100x100 sheet');
  assert.equal(res.totalPlaced, 2);
  assert.equal(res.unplacedPartIds.length, 0);
  const sh = res.sheets[0];
  assert.equal(sh.placedCount, 2);
  // One placed at 0° and the interlocking mate at 180°
  const angles = sh.placements.map(p => p.rotationDeg).sort((a, b) => a - b);
  assert.deepEqual(angles, [0, 180]);
  assert.ok(sh.utilization > 0.38, `expected interlocking utilization > 38% (got ${(sh.utilization * 100).toFixed(1)}%)`);
});

test('#1560 2D nesting respects grainLocked constraint, tracks holes/pierces, and allocates multiple sheets', () => {
  const plateWithHole = {
    id: 'panel',
    outer: rectPoly(80, 40),
    holes: [
      [[15, 15], [25, 15], [25, 25], [15, 25]],
      [[55, 15], [65, 15], [65, 25], [55, 25]],
    ],
    quantity: 5,
    grainLocked: true,
  };
  const res = nestSheetParts2D(
    [plateWithHole],
    { widthMM: 180, heightMM: 100, marginMM: 5, partGapMM: 3, kerfMM: 0.2 },
  );

  assert.equal(res.totalPlaced, 5);
  assert.equal(res.unplacedPartIds.length, 0);
  assert.ok(res.sheetCount >= 2, `5 panels overflow 1 sheet and allocate ${res.sheetCount} sheets`);
  // Each panel has 1 outer + 2 holes = 3 pierces -> 15 total pierces
  assert.equal(res.totalPierces, 15);
  for (const sh of res.sheets) {
    for (const pl of sh.placements) {
      assert.ok(pl.rotationDeg === 0 || pl.rotationDeg === 180, `grainLocked only allows 0/180 (got ${pl.rotationDeg})`);
      assert.equal(pl.holes.length, 2);
    }
  }
});

test('#1560 oversized part that exceeds stock sheet is cleanly reported in unplacedPartIds', () => {
  const res = nestSheetParts2D(
    [
      { id: 'small', outer: rectPoly(30, 20), quantity: 1 },
      { id: 'huge', outer: rectPoly(500, 500), quantity: 1 },
    ],
    { widthMM: 100, heightMM: 100, marginMM: 5 },
  );
  assert.equal(res.totalPlaced, 1);
  assert.deepEqual(res.unplacedPartIds, ['huge']);
});

test('#1560 explicit rotation angles cannot override a grain lock', () => {
  const plate = { outer: rectPoly(40, 15), rotationAnglesDeg: [90] };
  const sheet = { widthMM: 30, heightMM: 60, marginMM: 2 };
  const result = nestSheetParts2D([
    { ...plate, id: 'locked', grainLocked: true },
    { ...plate, id: 'unlocked' },
  ], sheet);
  assert.deepEqual(result.unplacedPartIds, ['locked']);
  assert.deepEqual(result.sheets.flatMap(s => s.placements.map(p => [p.partId, p.rotationDeg])), [['unlocked', 90]]);

  const allowed = nestSheetParts2D([
    { ...plate, id: 'locked', grainLocked: true, rotationAnglesDeg: [90, -180] },
  ], { widthMM: 60, heightMM: 30, marginMM: 2 });
  assert.equal(allowed.sheets[0].placements[0].rotationDeg, 180);
});

test('#1560 variable K-factor bend table, press-brake sequence collision check, >=85% 2440x1220 nesting & DXF/SVG cut-path export', () => {
  // 1. Variable K-factor lookup across alloys & forming processes
  const al5052 = lookupMaterialKFactor('aluminum-5052', 2.0, 2.0, 90, 'air-bending');
  const ss304 = lookupMaterialKFactor('stainless-304', 2.0, 2.0, 90, 'air-bending');
  const alCoin = lookupMaterialKFactor('aluminum-5052', 2.0, 2.0, 90, 'coining');
  assert.ok(al5052.kFactor < ss304.kFactor, 'stainless-304 has higher K-factor than aluminum-5052 at R/t=1');
  assert.ok(alCoin.kFactor > al5052.kFactor, 'coining shifts neutral axis outward vs air bending');
  // Analytical bend allowance verification: BA = (pi/2) * (R + K*t)
  const expectedBA = (Math.PI / 2) * (2.0 + al5052.kFactor * 2.0);
  assert.ok(Math.abs(al5052.bendAllowanceMM - expectedBA) < 1e-9);
  assert.throws(() => lookupMaterialKFactor('aluminum-5052', 0, 2, 90), /thicknessMM/);

  // 2. Press-brake bend sequence collision check on 4-flange tray with inward return lips on left/right walls
  const enclosure = {
    baseWidthMM: 160,
    baseDepthMM: 120,
    flanges: [
      { id: 'front', side: 'front', heightMM: 42 },
      { id: 'back', side: 'back', heightMM: 42 },
      { id: 'left', side: 'left', heightMM: 42, returnLipMM: 32 },
      { id: 'right', side: 'right', heightMM: 42, returnLipMM: 32 },
    ],
  };
  const tooling = {
    punchHeightMM: 65,
    punchBodyWidthMM: 105,
    gooseneckReliefMM: 25,
    dieOpeningMM: 16,
  };
  // Bad order: bending lipped left/right first traps punch when trying to bend front/back between them
  const badSim = simulateBendSequence(enclosure, ['left', 'right', 'front', 'back'], tooling);
  assert.equal(badSim.collisionFree, false);
  assert.ok(badSim.collidingStepIndex !== null && badSim.minClearanceMM < 0);
  // Recommended order: bend front/back first, then left/right -> collision-free!
  const goodSim = simulateBendSequence(enclosure, badSim.recommendedOrder, tooling);
  assert.equal(goodSim.collisionFree, true);
  assert.ok(goodSim.minClearanceMM > 0);

  // 3. Standard 2440x1220 mm laser sheet nesting >= 85% utilization + DXF & SVG cut-path export
  const enclosureBlank = rectPoly(470, 390);
  const coverPanel = rectPoly(470, 390);
  const gussetStrip = rectPoly(230, 190);
  const nest = nestSheetParts2D(
    [
      { id: 'ENCL_BASE', outer: enclosureBlank, holes: [[[40, 40], [110, 40], [110, 80], [40, 80]]], quantity: 7 },
      { id: 'ENCL_LID', outer: coverPanel, quantity: 7 },
      { id: 'BRK_SIDE', outer: gussetStrip, quantity: 4 },
    ],
    { widthMM: 2440, heightMM: 1220, marginMM: 10, partGapMM: 4, kerfMM: 0.2, gridStepMM: 40 },
  );
  assert.equal(nest.sheetCount, 1);
  assert.equal(nest.totalPlaced, 18);
  assert.equal(nest.unplacedPartIds.length, 0);
  assert.ok(nest.overallUtilization >= 0.85, `expected >= 85% utilization, got ${(nest.overallUtilization * 100).toFixed(2)}%`);

  const dxf = exportNestedSheetDxf(nest.sheets[0]);
  assert.ok(dxf.includes('SHEET_BORDER') && dxf.includes('CUT_OUTER') && dxf.includes('CUT_INNER') && dxf.includes('EOF'));
  const svg = exportNestedSheetSvg(nest.sheets[0]);
  assert.ok(svg.startsWith('<svg') && svg.includes('SHEET 1') && svg.includes('ENCL_BASE'));
});
