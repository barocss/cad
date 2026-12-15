import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import {
  applyFlatCutToFoldedSheet,
  bendTableProblem,
  contourFlangeSection,
  flatPattern,
  generateCornerRelief,
  lookupBend,
  lookupMaterialKFactor,
  nestSheetParts2D,
  recommendedCornerReliefSize,
  registerCadSheetOperations,
  simulateBendSequence,
} from '../src/index.ts';
import { buildSheetExtrudedHole } from '../src/sheet-extruded-hole.ts';
import { buildSheetCardGuideTools } from '../src/sheet-card-guide.ts';
import { buildSheetKnockoutTools } from '../src/sheet-knockout.ts';
import { buildSheetBridgeLance } from '../src/sheet-bridge-lance.ts';
import { buildSheetLouver } from '../src/sheet-louver.ts';
import { buildSheetDimple } from '../src/sheet-dimple.ts';
import { buildSheetHalfShearTools } from '../src/sheet-half-shear.ts';
import { buildSheetLanceTabTools } from '../src/sheet-lance-tab.ts';
import { planSheetGusset } from '../src/sheet-gusset.ts';

registerCadSheetOperations();

const makeFail = () => (code, msg) => {
  const err = new Error(`[${code}] ${msg}`);
  err.code = code;
  throw err;
};

const samplePlateSnap = evaluateCadPart({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 80] },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
  ],
});
const plateOut = outputOf(samplePlateSnap, 'plate');

const sampleBendSnap = evaluateCadPart({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    { id: 'lb', kind: 'sheet-contour', path: [[0, 0], [40, 0], [40, 35]], side: 'left', width: 50, thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
  ],
});
const bendOut = outputOf(sampleBendSnap, 'lb');

const xyFrame = {
  origin: [0, 0, 2],
  uAxis: [1, 0, 0],
  vAxis: [0, 1, 0],
  normal: [0, 0, 1],
  vSign: 1,
  cardinalAxis: 'z',
  cardinalSign: 1,
};

test('#3972 buildSheetExtrudedHole guards non-finite inputs, invalid direction, and 0*Infinity spacing on count=1', () => {
  const fail = makeFail();
  const base = {
    id: 'eh',
    targetBrep: plateOut.brep,
    targetSheet: plateOut.sheet,
    faceName: 'plate.top',
    center: [50, 40],
    innerDiameter: 6,
    height: 3.5,
    wallThickness: 1.5,
    flare: 0.5,
    count: 1,
    spacing: 20,
    angleDeg: 0,
    direction: 'up',
    fail,
  };

  // count === 1 with non-finite spacing MUST succeed cleanly (no 0 * Infinity = NaN)
  for (const spacing of [Infinity, -Infinity, Number.NaN]) {
    const res = buildSheetExtrudedHole({ ...base, count: 1, spacing });
    assert.equal(res.collarCount, 1);
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  }

  // count > 1 with non-finite spacing MUST fail cleanly
  for (const spacing of [Infinity, -Infinity, Number.NaN, 0, -1]) {
    assert.throws(() => buildSheetExtrudedHole({ ...base, count: 2, spacing }), /PARAMETER/);
  }

  // Invalid direction, non-finite center, non-finite thickness/dimensions MUST fail cleanly
  assert.throws(() => buildSheetExtrudedHole({ ...base, direction: 'sideways' }), /PARAMETER/);
  for (const bad of [Number.NaN, Infinity, -Infinity]) {
    assert.throws(() => buildSheetExtrudedHole({ ...base, center: [bad, 40] }), /PARAMETER/);
    assert.throws(() => buildSheetExtrudedHole({ ...base, center: [50, bad] }), /PARAMETER/);
    assert.throws(() => buildSheetExtrudedHole({ ...base, innerDiameter: bad }), /PARAMETER/);
    assert.throws(() => buildSheetExtrudedHole({ ...base, height: bad }), /PARAMETER/);
    assert.throws(() => buildSheetExtrudedHole({ ...base, wallThickness: bad }), /PARAMETER/);
    assert.throws(() => buildSheetExtrudedHole({ ...base, flare: bad }), /PARAMETER/);
    assert.throws(() => buildSheetExtrudedHole({ ...base, angleDeg: bad }), /PARAMETER/);
    assert.throws(() => buildSheetExtrudedHole({ ...base, targetSheet: { ...plateOut.sheet, thickness: bad } }), /PARAMETER/);
  }
});

test('#3973 buildSheetCardGuideTools & buildSheetKnockoutTools reject bad styles, NaN/Infinity, and non-positive sheetThickness', () => {
  const fail = makeFail();
  const baseGuide = {
    center: [0, 0],
    style: 'lanced',
    length: 30,
    slotWidth: 2,
    railHeight: 5,
    railWidth: 3,
    leadIn: 4,
    angleDeg: 0,
    sheetThickness: 1.5,
  };

  // Invalid style must not silently fall back to embossed
  assert.throws(() => buildSheetCardGuideTools(xyFrame, { ...baseGuide, style: 'invalid' }, 'cg', fail), /PARAMETER/);
  assert.throws(() => buildSheetCardGuideTools(xyFrame, { ...baseGuide, sheetThickness: 0 }, 'cg', fail), /PARAMETER/);
  assert.throws(() => buildSheetCardGuideTools(xyFrame, { ...baseGuide, sheetThickness: -1 }, 'cg', fail), /PARAMETER/);

  for (const bad of [Number.NaN, Infinity, -Infinity]) {
    assert.throws(() => buildSheetCardGuideTools(xyFrame, { ...baseGuide, center: [bad, 0] }, 'cg', fail), /PARAMETER/);
    assert.throws(() => buildSheetCardGuideTools(xyFrame, { ...baseGuide, length: bad }, 'cg', fail), /PARAMETER/);
    assert.throws(() => buildSheetCardGuideTools(xyFrame, { ...baseGuide, slotWidth: bad }, 'cg', fail), /PARAMETER/);
    assert.throws(() => buildSheetCardGuideTools(xyFrame, { ...baseGuide, railHeight: bad }, 'cg', fail), /PARAMETER/);
    assert.throws(() => buildSheetCardGuideTools(xyFrame, { ...baseGuide, railWidth: bad }, 'cg', fail), /PARAMETER/);
    assert.throws(() => buildSheetCardGuideTools(xyFrame, { ...baseGuide, leadIn: bad }, 'cg', fail), /PARAMETER/);
    assert.throws(() => buildSheetCardGuideTools(xyFrame, { ...baseGuide, sheetThickness: bad }, 'cg', fail), /PARAMETER/);
  }

  const baseKo = {
    center: [0, 0],
    diameter: 20,
    outerDiameter: 0,
    kerfWidth: 0.8,
    tabCount: 2,
    tabWidth: 2.5,
    angleDeg: 0,
    depth: null,
    sheetThickness: 1.5,
  };

  assert.throws(() => buildSheetKnockoutTools(true, xyFrame, { ...baseKo, sheetThickness: 0 }, 'ko', fail), /PARAMETER/);
  assert.throws(() => buildSheetKnockoutTools(true, xyFrame, { ...baseKo, sheetThickness: -1 }, 'ko', fail), /PARAMETER/);
  for (const bad of [Number.NaN, Infinity, -Infinity]) {
    assert.throws(() => buildSheetKnockoutTools(true, xyFrame, { ...baseKo, center: [bad, 0] }, 'ko', fail), /PARAMETER/);
    assert.throws(() => buildSheetKnockoutTools(true, xyFrame, { ...baseKo, diameter: bad }, 'ko', fail), /PARAMETER/);
    assert.throws(() => buildSheetKnockoutTools(true, xyFrame, { ...baseKo, outerDiameter: bad }, 'ko', fail), /PARAMETER/);
    assert.throws(() => buildSheetKnockoutTools(true, xyFrame, { ...baseKo, kerfWidth: bad }, 'ko', fail), /PARAMETER/);
    assert.throws(() => buildSheetKnockoutTools(true, xyFrame, { ...baseKo, tabWidth: bad }, 'ko', fail), /PARAMETER/);
    assert.throws(() => buildSheetKnockoutTools(true, xyFrame, { ...baseKo, depth: bad }, 'ko', fail), /PARAMETER/);
    assert.throws(() => buildSheetKnockoutTools(true, xyFrame, { ...baseKo, sheetThickness: bad }, 'ko', fail), /PARAMETER/);
  }
});

test('Sweep #6 sibling sheet forming builders reject NaN/Infinity/bad-enums and handle count=1 non-finite spacing cleanly', () => {
  const fail = makeFail();

  // Bridge lance: count=1 with Infinity/NaN spacing succeeds, bad direction/Infinity fails
  const baseBridge = {
    id: 'bl',
    targetBrep: plateOut.brep,
    targetSheet: plateOut.sheet,
    faceName: 'plate.top',
    center: [50, 40],
    length: 20,
    width: 5,
    height: 4,
    legAngleDeg: 60,
    count: 1,
    spacing: Infinity,
    angleDeg: 0,
    direction: 'up',
    fail,
  };
  const blRes = buildSheetBridgeLance(baseBridge);
  assert.equal(blRes.bridgeCount, 1);
  assert.equal(checkBrep(blRes.brep, { strict: true }).valid, true);
  assert.throws(() => buildSheetBridgeLance({ ...baseBridge, count: 2, spacing: Infinity }), /PARAMETER/);
  assert.throws(() => buildSheetBridgeLance({ ...baseBridge, direction: 'bogus' }), /PARAMETER/);
  assert.throws(() => buildSheetBridgeLance({ ...baseBridge, center: [Number.NaN, 40] }), /PARAMETER/);
  assert.throws(() => buildSheetBridgeLance({ ...baseBridge, length: Infinity }), /PARAMETER/);

  // Louver: count=1 with Infinity/NaN spacing succeeds, bad direction/Infinity fails
  const baseLouver = {
    id: 'lv',
    targetBrep: plateOut.brep,
    targetSheet: plateOut.sheet,
    faceName: 'plate.top',
    center: [50, 40],
    length: 24,
    width: 6,
    height: 4,
    count: 1,
    spacing: Number.NaN,
    angleDeg: 0,
    direction: 'up',
    fail,
  };
  const lvRes = buildSheetLouver(baseLouver);
  assert.equal(lvRes.louverCount, 1);
  assert.equal(checkBrep(lvRes.brep, { strict: true }).valid, true);
  assert.throws(() => buildSheetLouver({ ...baseLouver, count: 2, spacing: Infinity }), /PARAMETER/);
  assert.throws(() => buildSheetLouver({ ...baseLouver, direction: 'bogus' }), /PARAMETER/);
  assert.throws(() => buildSheetLouver({ ...baseLouver, width: Infinity }), /PARAMETER/);

  // Dimple: bad direction & Infinity/NaN
  const baseDimple = {
    id: 'dm',
    targetBrep: plateOut.brep,
    targetSheet: plateOut.sheet,
    faceName: 'plate.top',
    center: [50, 40],
    shape: 'round',
    size: 16,
    depth: 3,
    draftAngle: 15,
    holeDiameter: 0,
    angleDeg: 0,
    direction: 'up',
    fail,
  };
  assert.throws(() => buildSheetDimple({ ...baseDimple, direction: 'bogus' }), /PARAMETER/);
  assert.throws(() => buildSheetDimple({ ...baseDimple, size: Infinity }), /PARAMETER/);
  assert.throws(() => buildSheetDimple({ ...baseDimple, center: [Infinity, 0] }), /PARAMETER/);

  // Half-shear & Lance-tab: NaN/Infinity/non-positive thickness & NaN holeDiameter
  assert.throws(() => buildSheetHalfShearTools(xyFrame, {
    center: [0, 0], shape: 'round', diameter: 6, slotLength: 10, depth: 0.8,
    chamfer: 0.2, recess: true, direction: 'up', angleDeg: 0, sheetThickness: Number.NaN,
  }, 'hs', fail), /PARAMETER/);
  assert.throws(() => buildSheetHalfShearTools(xyFrame, {
    center: [Number.NaN, 0], shape: 'round', diameter: 6, slotLength: 10, depth: 0.8,
    chamfer: 0.2, recess: true, direction: 'up', angleDeg: 0, sheetThickness: 2,
  }, 'hs', fail), /PARAMETER/);
  assert.throws(() => buildSheetLanceTabTools(xyFrame, {
    center: [0, 0], length: 12, width: 6, bendAngle: 45, holeDiameter: Number.NaN,
    direction: 'up', angleDeg: 0, sheetThickness: 1.5,
  }, 'lt', fail), /PARAMETER/);
  assert.throws(() => buildSheetLanceTabTools(xyFrame, {
    center: [0, 0], length: Infinity, width: 6, bendAngle: 45, holeDiameter: 0,
    direction: 'up', angleDeg: 0, sheetThickness: 1.5,
  }, 'lt', fail), /PARAMETER/);

  // Gusset: NaN count / offset / Infinity spacing / invalid profile
  const baseGusset = {
    targetBrep: bendOut.brep,
    targetSheet: bendOut.sheet,
    faceName: 'lb.bend1.inner',
    width: 8,
    leg1: 12,
    leg2: 12,
    profile: 'triangular',
    stamped: true,
    count: 1,
    spacing: 20,
    offset: 0,
    fail,
  };
  assert.throws(() => planSheetGusset({ ...baseGusset, count: Number.NaN }), /PARAMETER/);
  assert.throws(() => planSheetGusset({ ...baseGusset, offset: Infinity }), /PARAMETER/);
  assert.throws(() => planSheetGusset({ ...baseGusset, profile: 'curved' }), /PARAMETER/);
  assert.throws(() => planSheetGusset({ ...baseGusset, count: 2, spacing: Infinity }), /PARAMETER/);
});

test('Sweep #6 sheet-metal, nesting, corner-relief, K-factor, bend-sequence, flat-pattern & simultaneous guards', () => {
  // contourFlangeSection
  assert.throws(() => contourFlangeSection([[0, 0], [20, 0]], 'invalid', 1.5, 2, 'c'), /PARAMETER|side/);
  assert.throws(() => contourFlangeSection([[0, 0], [20, 0]], 'left', Infinity, 2, 'c'), /thickness/);
  assert.throws(() => contourFlangeSection([[0, 0], [Number.NaN, 0]], 'left', 1.5, 2, 'c'), /finite/);

  // bendTableProblem & lookupBend
  assert.ok(bendTableProblem({ id: 't', sources: 'not-array', rows: [{ thickness: 1, radius: 1, kFactor: 0.4, estimate: true }] }));
  const miss = lookupBend({ id: 't', rows: [{ thickness: 1, radius: 1, kFactor: 0.4, estimate: true }] }, Number.NaN, 1, Math.PI / 2);
  assert.ok('miss' in miss);

  // lookupMaterialKFactor prototype-key and invalid-enum safety
  for (const bad of ['toString', 'constructor', '__proto__', 'unregistered-alloy']) {
    assert.throws(() => lookupMaterialKFactor(bad, 2, 2, 90, 'air-bending'), /Unsupported sheet material/);
  }
  for (const bad of ['toString', 'constructor', '__proto__', 'forging']) {
    assert.throws(() => lookupMaterialKFactor('aluminum-5052', 2, 2, 90, bad), /Unsupported bend process/);
  }

  // Corner relief & Nesting DoS / non-finite guards
  assert.throws(() => recommendedCornerReliefSize(Number.NaN, 2), RangeError);
  assert.throws(() => generateCornerRelief({
    style: 'round', corner: [0, 0], dirIn: [1, 0], dirOut: [0, 1],
    thicknessMM: 2, bendRadiusMM: 2, arcSegments: Infinity,
  }), RangeError);
  assert.throws(() => generateCornerRelief({
    style: 'bogus', corner: [0, 0], dirIn: [1, 0], dirOut: [0, 1],
    thicknessMM: 2, bendRadiusMM: 2,
  }), RangeError);

  const sq = [[0, 0], [20, 0], [20, 20], [0, 20]];
  assert.throws(() => nestSheetParts2D([{ id: 'p', outer: sq }], { widthMM: Infinity, heightMM: 100 }), RangeError);
  assert.throws(() => nestSheetParts2D([{ id: 'p', outer: sq }], { widthMM: 100, heightMM: 100, gridStepMM: 0 }), RangeError);
  assert.throws(() => nestSheetParts2D([{ id: 'p', outer: sq, quantity: Infinity }], { widthMM: 100, heightMM: 100 }), RangeError);
  assert.throws(() => nestSheetParts2D([{ id: 'p', outer: [[Number.NaN, 0], [10, 0], [10, 10]] }], { widthMM: 100, heightMM: 100 }), RangeError);

  // simulateBendSequence non-finite & bad side guards
  assert.throws(() => simulateBendSequence(
    { baseWidthMM: Infinity, baseDepthMM: 100, flanges: [] },
    [],
    { punchHeightMM: 80, punchBodyWidthMM: 20, gooseneckReliefMM: 10, dieOpeningMM: 12 },
  ), RangeError);
  assert.throws(() => simulateBendSequence(
    { baseWidthMM: 100, baseDepthMM: 100, flanges: [{ id: 'f1', side: 'top', heightMM: 20 }] },
    ['f1'],
    { punchHeightMM: 80, punchBodyWidthMM: 20, gooseneckReliefMM: 10, dieOpeningMM: 12 },
  ), RangeError);

  // flatPattern Infinity thickness guard
  assert.throws(() => flatPattern(plateOut.brep, { thickness: Infinity, kFactor: 0.44 }), /NOT_A_SHEET/);

  // applyFlatCutToFoldedSheet non-finite cut guards
  assert.throws(() => applyFlatCutToFoldedSheet({
    brep: plateOut.brep,
    sheet: plateOut.sheet,
    id: 'bad_cut',
    cut: { kind: 'rectangle', center: [10, 10], width: Infinity, height: 5 },
  }), /PARAMETER|finite/);
  assert.throws(() => applyFlatCutToFoldedSheet({
    brep: plateOut.brep,
    sheet: plateOut.sheet,
    id: 'bad_cut2',
    cut: { kind: 'slot', center: [Number.NaN, 10], length: 12, width: 4 },
  }), /PARAMETER|finite/);
});
