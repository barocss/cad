import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateCadPart,
  checkBrep,
  brepMassProperties,
  faceGeometry,
  offsetToolBodyForCut,
  booleanCutWithClearance,
  kernelDiagnosticOf,
} from '../dist/index.js';

function evalSingleBrep(features, parameters = {}) {
  const out = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });
  const last = out.outputs[out.outputs.length - 1];
  assert.ok(last && last.brep, 'expected evaluated B-Rep output');
  return { out, brep: last.brep };
}

function makeBlockAndPin({ pinZFrom = 5, pinHeight = 20, pinR = 5, blockSize = 30, blockHeight = 20 } = {}) {
  const { brep: block } = evalSingleBrep([
    { id: 's_blk', kind: 'sketch', profile: 'rectangle', min: [-blockSize / 2, -blockSize / 2], max: [blockSize / 2, blockSize / 2] },
    { id: 'block', kind: 'extrude', sketch: 's_blk', height: blockHeight },
  ]);
  const { brep: pin } = evalSingleBrep([
    { id: 's_pin', kind: 'sketch', profile: 'circle', center: [0, 0], radius: pinR },
    { id: 'pin', kind: 'extrude', sketch: 's_pin', from: pinZFrom, height: pinHeight },
  ]);
  return { block, pin };
}

function makeBlockAndSlider({ sliderW = 10, sliderD = 10, sliderZFrom = 10, sliderH = 14 } = {}) {
  const { brep: block } = evalSingleBrep([
    { id: 's_blk', kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] },
    { id: 'block', kind: 'extrude', sketch: 's_blk', height: 20 },
  ]);
  const { brep: slider } = evalSingleBrep([
    { id: 's_sld', kind: 'sketch', profile: 'rectangle', min: [-sliderW / 2, -sliderD / 2], max: [sliderW / 2, sliderD / 2] },
    { id: 'slider', kind: 'extrude', sketch: 's_sld', from: sliderZFrom, height: sliderH },
  ]);
  return { block, slider };
}

test('#3867 pin-in-block positive (+0.2 mm) clearance and negative (-0.05 mm) press-fit cuts leave original tool untouched', () => {
  const { block, pin } = makeBlockAndPin({ pinZFrom: 5, pinHeight: 20, pinR: 5 });
  const pinSnapshotBefore = JSON.stringify(pin);

  // Positive clearance +0.2 mm: bore radius = 5.2 mm, pocket floor z = 4.8 mm -> cut depth = 15.2 mm
  const clearance = booleanCutWithClearance(block, pin, { offset: 0.2, id: 'pin_clr' });
  assert.equal(checkBrep(clearance, { strict: true }).valid, true);
  assert.equal(JSON.stringify(pin), pinSnapshotBefore, 'original pin tool body must NEVER be mutated');

  const boreCyls = clearance.faces
    .map(f => faceGeometry(f))
    .filter(g => g.kind === 'cylinder');
  assert.ok(boreCyls.length >= 2, 'expected bore cylindrical half-faces');
  for (const cy of boreCyls) {
    assert.ok(Math.abs(cy.r - 5.2) < 1e-4, `expected bore radius 5.2 mm, got ${cy.r}`);
  }
  const expectedClearanceVol = 30 * 30 * 20 - Math.PI * 5.2 * 5.2 * (20 - 4.8);
  const actualClearanceVol = brepMassProperties(clearance, 1).volume;
  assert.ok(
    Math.abs(actualClearanceVol - expectedClearanceVol) < 1e-2,
    `expected clearance block volume ${expectedClearanceVol}, got ${actualClearanceVol}`,
  );

  // Negative press-fit -0.05 mm: bore radius = 4.95 mm, pocket floor z = 5.05 mm -> cut depth = 14.95 mm
  const pressFit = booleanCutWithClearance(block, pin, { offset: -0.05, id: 'pin_press' });
  assert.equal(checkBrep(pressFit, { strict: true }).valid, true);
  assert.equal(JSON.stringify(pin), pinSnapshotBefore, 'original pin tool body must NEVER be mutated on negative offset');

  const pressCyls = pressFit.faces
    .map(f => faceGeometry(f))
    .filter(g => g.kind === 'cylinder');
  assert.ok(pressCyls.length >= 2);
  for (const cy of pressCyls) {
    assert.ok(Math.abs(cy.r - 4.95) < 1e-4, `expected press-fit bore radius 4.95 mm, got ${cy.r}`);
  }
  const expectedPressVol = 30 * 30 * 20 - Math.PI * 4.95 * 4.95 * (20 - 5.05);
  const actualPressVol = brepMassProperties(pressFit, 1).volume;
  assert.ok(
    Math.abs(actualPressVol - expectedPressVol) < 1e-2,
    `expected press-fit block volume ${expectedPressVol}, got ${actualPressVol}`,
  );
});

test('#3867 slider-in-slot positive (+0.2 mm) & negative (-0.05 mm) cuts match exact slot dimensions', () => {
  const { block, slider } = makeBlockAndSlider({ sliderW: 10, sliderD: 10, sliderZFrom: 10, sliderH: 14 });
  const sliderBefore = JSON.stringify(slider);

  const clr = booleanCutWithClearance(block, slider, { offset: 0.2, id: 'sld_clr' });
  assert.equal(checkBrep(clr, { strict: true }).valid, true);
  assert.equal(JSON.stringify(slider), sliderBefore);
  // Pocket spans X=[-5.2, 5.2], Y=[-5.2, 5.2], Z=[9.8, 20] -> vol removed = 10.4 * 10.4 * 10.2
  const expectedClrVol = 30 * 30 * 20 - 10.4 * 10.4 * 10.2;
  assert.ok(Math.abs(brepMassProperties(clr, 1).volume - expectedClrVol) < 1e-3);

  const press = booleanCutWithClearance(block, slider, { offset: -0.05, id: 'sld_press' });
  assert.equal(checkBrep(press, { strict: true }).valid, true);
  assert.equal(JSON.stringify(slider), sliderBefore);
  // Pocket spans X=[-4.95, 4.95], Y=[-4.95, 4.95], Z=[10.05, 20] -> vol removed = 9.9 * 9.9 * 9.95
  const expectedPressVol = 30 * 30 * 20 - 9.9 * 9.9 * 9.95;
  assert.ok(Math.abs(brepMassProperties(press, 1).volume - expectedPressVol) < 1e-3);
});

test('#3867 offsetFaces: "selected" offsets only targeted walls and cuts unmodified when no faces match a tool', () => {
  const { block, slider } = makeBlockAndSlider({ sliderW: 10, sliderD: 10, sliderZFrom: 10, sliderH: 14 });
  // Find X-facing walls (normal ±X) on slider dynamically so test doesn't assume side index ordering.
  const xWallNames = slider.faces
    .filter(f => {
      const g = faceGeometry(f);
      return g.kind === 'plane' && Math.abs(g.n[0]) > 0.99;
    })
    .map(f => f.name);
  assert.equal(xWallNames.length, 2);

  // Offset ONLY the two X-walls by +0.2 mm: X width = 10.4, Y width = 10.0 (flush), floor Z = 10.0 (flush)!
  const selectiveCut = booleanCutWithClearance(block, slider, {
    offset: 0.2,
    offsetFaces: 'selected',
    facesToOffset: xWallNames,
    id: 'sld_sel',
  });
  assert.equal(checkBrep(selectiveCut, { strict: true }).valid, true);
  const expectedSelVol = 30 * 30 * 20 - 10.4 * 10.0 * 10.0;
  assert.ok(
    Math.abs(brepMassProperties(selectiveCut, 1).volume - expectedSelVol) < 1e-3,
    `expected selective slot volume ${expectedSelVol}, got ${brepMassProperties(selectiveCut, 1).volume}`,
  );

  // When facesToOffset matches NO face on the tool, tool is used unmodified (modified: false)
  const unmatched = offsetToolBodyForCut(slider, {
    offset: 0.5,
    offsetFaces: 'selected',
    facesToOffset: ['nonexistent.face'],
  });
  assert.equal(unmatched.modified, false);
  assert.equal(unmatched.brep, slider);

  // Selected cylindrical wall only on a pin: radial clearance +0.2 mm while blind floor stays flush at Z=5.0 mm!
  // Selecting a single half-cylinder patch ('pin.side0#1') also expands coaxially across the full cylinder carrier.
  const { block: blk2, pin } = makeBlockAndPin({ pinZFrom: 5, pinHeight: 20, pinR: 5 });
  const pinSideCut = booleanCutWithClearance(blk2, pin, {
    offset: 0.2,
    offsetFaces: 'selected',
    facesToOffset: ['pin.side0#1'],
    id: 'pin_side_only',
  });
  assert.equal(checkBrep(pinSideCut, { strict: true }).valid, true);
  const expectedPinSideVol = 30 * 30 * 20 - Math.PI * 5.2 * 5.2 * (20 - 5.0);
  assert.ok(Math.abs(brepMassProperties(pinSideCut, 1).volume - expectedPinSideVol) < 1e-2);

  // Multi-tool selective cut: two pins in one block, only pinA matched by facesToOffset -> pinB cuts unmodified!
  const { brep: pinA } = evalSingleBrep([
    { id: 's_pa', kind: 'sketch', profile: 'circle', center: [-7, 0], radius: 3 },
    { id: 'pinA', kind: 'extrude', sketch: 's_pa', from: 5, height: 20 },
  ]);
  const { brep: pinB } = evalSingleBrep([
    { id: 's_pb', kind: 'sketch', profile: 'circle', center: [7, 0], radius: 3 },
    { id: 'pinB', kind: 'extrude', sketch: 's_pb', from: 5, height: 20 },
  ]);
  const multiCut = booleanCutWithClearance(blk2, [pinA, pinB], {
    offset: 0.25,
    offsetFaces: 'selected',
    facesToOffset: ['pinA.side0'],
    id: 'multi_sel',
  });
  assert.equal(checkBrep(multiCut, { strict: true }).valid, true);
  const expectedMultiVol = 30 * 30 * 20 - (Math.PI * 3.25 * 3.25 + Math.PI * 3.0 * 3.0) * 15;
  assert.ok(Math.abs(brepMassProperties(multiCut, 1).volume - expectedMultiVol) < 1e-2);
});

test('#3867 offsetEdges: "round" rounds edges between offset faces with exact radius and strict B-Rep validity', () => {
  const { block, slider } = makeBlockAndSlider({ sliderW: 10, sliderD: 10, sliderZFrom: 10, sliderH: 14 });
  const sideWallNames = slider.faces
    .filter(f => {
      const g = faceGeometry(f);
      return g.kind === 'plane' && Math.abs(g.n[2]) < 0.1;
    })
    .map(f => f.name);
  assert.equal(sideWallNames.length, 4);

  // 1. Selected 4 side walls + offsetEdges: 'round' with default roundRadius (= |offset| = 0.2 mm)
  const roundedDefault = booleanCutWithClearance(block, slider, {
    offset: 0.2,
    offsetFaces: 'selected',
    facesToOffset: sideWallNames,
    offsetEdges: 'round',
    id: 'sld_rnd_def',
  });
  assert.equal(checkBrep(roundedDefault, { strict: true }).valid, true);
  const cornerCylsDef = roundedDefault.faces
    .map(f => faceGeometry(f))
    .filter(g => g.kind === 'cylinder');
  assert.equal(cornerCylsDef.length, 4, 'expected 4 rounded vertical corner fillet faces');
  for (const cy of cornerCylsDef) {
    assert.ok(Math.abs(cy.r - 0.2) < 1e-4, `expected default roundRadius 0.2 mm, got ${cy.r}`);
  }
  // Exact analytical volume of rounded-corner slot:
  // pocket area = 10.4² - (4 - π) * 0.2², depth = 10.0 (floor un-offset)
  const expectedDefVol = 30 * 30 * 20 - (10.4 * 10.4 - (4 - Math.PI) * 0.2 * 0.2) * 10.0;
  assert.ok(Math.abs(brepMassProperties(roundedDefault, 1).volume - expectedDefVol) < 1e-2);

  // 2. Explicit roundRadius = 1.0 mm on the 4 vertical walls
  const roundedCustom = booleanCutWithClearance(block, slider, {
    offset: 0.2,
    offsetFaces: 'selected',
    facesToOffset: sideWallNames,
    offsetEdges: 'round',
    roundRadius: 1.0,
    id: 'sld_rnd_r1',
  });
  assert.equal(checkBrep(roundedCustom, { strict: true }).valid, true);
  const cornerCylsCustom = roundedCustom.faces
    .map(f => faceGeometry(f))
    .filter(g => g.kind === 'cylinder');
  assert.equal(cornerCylsCustom.length, 4);
  for (const cy of cornerCylsCustom) {
    assert.ok(Math.abs(cy.r - 1.0) < 1e-4, `expected custom roundRadius 1.0 mm, got ${cy.r}`);
  }
  const expectedCustomVol = 30 * 30 * 20 - (10.4 * 10.4 - (4 - Math.PI) * 1.0 * 1.0) * 10.0;
  assert.ok(Math.abs(brepMassProperties(roundedCustom, 1).volume - expectedCustomVol) < 1e-2);

  // 3. offsetFaces: 'all' + offsetEdges: 'round' on full slider (all 12 edges rounded with spherical corners!)
  const allRoundedSlider = booleanCutWithClearance(block, slider, {
    offset: 0.5,
    offsetFaces: 'all',
    offsetEdges: 'round',
    id: 'sld_all_rnd',
  });
  assert.equal(checkBrep(allRoundedSlider, { strict: true }).valid, true);

  // 4. offsetFaces: 'all' + offsetEdges: 'round' on cylindrical pin (circular rim rounded with exact torus!)
  const { block: blk2, pin } = makeBlockAndPin({ pinZFrom: 5, pinHeight: 20, pinR: 5 });
  const allRoundedPin = booleanCutWithClearance(blk2, pin, {
    offset: 0.3,
    offsetFaces: 'all',
    offsetEdges: 'round',
    id: 'pin_all_rnd',
  });
  assert.equal(checkBrep(allRoundedPin, { strict: true }).valid, true);
});

test('#3867 evaluateCadPart difference feature supports parametric clearance offset and keepTool: true without mutating tool', () => {
  const out = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { clearance: 0.2 },
    features: [
      { id: 's_blk', kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] },
      { id: 'block', kind: 'extrude', sketch: 's_blk', height: 20 },
      { id: 's_pin', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
      { id: 'pin', kind: 'extrude', sketch: 's_pin', from: 5, height: 20 },
      {
        id: 'cut',
        kind: 'difference',
        target: 'block',
        tool: 'pin',
        keepTool: true,
        offset: { expr: 'clearance' },
      },
    ],
  });

  // Both pin (kept untouched!) and cut block must be emitted as outputs.
  const pinOut = out.outputs.find(o => o.id === 'pin');
  const cutOut = out.outputs.find(o => o.id === 'cut');
  assert.ok(pinOut && pinOut.brep, 'kept tool body must remain in outputs');
  assert.ok(cutOut && cutOut.brep, 'cut body must be in outputs');
  assert.equal(checkBrep(pinOut.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(cutOut.brep, { strict: true }).valid, true);

  // Kept tool still has exact nominal R = 5.0 mm (untouched!)
  const keptPinVol = brepMassProperties(pinOut.brep, 1).volume;
  assert.ok(Math.abs(keptPinVol - Math.PI * 5 * 5 * 20) < 1e-2);
  // Cut block has exact clearance bore R = 5.2 mm and floor Z = 4.8 mm
  const expectedCutVol = 30 * 30 * 20 - Math.PI * 5.2 * 5.2 * (20 - 4.8);
  assert.ok(Math.abs(brepMassProperties(cutOut.brep, 1).volume - expectedCutVol) < 1e-2);
});

test('#3867 excessive negative offset collapse, L-shape self-intersection, and invalid inputs fail atomically with structured diagnostics', () => {
  const { block, slider } = makeBlockAndSlider({ sliderW: 10, sliderD: 10, sliderZFrom: 10, sliderH: 14 });
  const { pin } = makeBlockAndPin({ pinZFrom: 5, pinHeight: 20, pinR: 5 });

  // 1. Box collapsed to zero width (-5 mm) or inverted (-6 mm)
  for (const badOff of [-5, -6]) {
    assert.throws(
      () => booleanCutWithClearance(block, slider, { offset: badOff }),
      err => {
        const diag = kernelDiagnosticOf(err);
        assert.equal(diag?.diagnosticCode, 'COMBINE_OFFSET_TOOL_COLLAPSED');
        return true;
      },
    );
  }

  // 2. Cylinder pin collapsed to zero / negative radius (-5 mm, -6 mm)
  for (const badOff of [-5, -6]) {
    assert.throws(
      () => offsetToolBodyForCut(pin, { offset: badOff }),
      err => {
        const diag = kernelDiagnosticOf(err);
        assert.equal(diag?.diagnosticCode, 'COMBINE_OFFSET_TOOL_COLLAPSED');
        return true;
      },
    );
  }

  // 3. Concave L-shaped slider whose thin 2 mm leg pinches off at offset = -1.2 mm
  const { brep: lSlider } = evalSingleBrep([
    {
      id: 's_l',
      kind: 'sketch',
      profile: 'polygon',
      points: [[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10]],
    },
    { id: 'l_sld', kind: 'extrude', sketch: 's_l', height: 10 },
  ]);
  assert.throws(
    () => offsetToolBodyForCut(lSlider, { offset: -1.2 }),
    err => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'COMBINE_OFFSET_TOOL_COLLAPSED');
      return true;
    },
  );

  // 4. Invalid numeric / enum inputs -> COMBINE_OFFSET_INVALID_INPUT
  for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => offsetToolBodyForCut(slider, { offset: badNum }),
      err => kernelDiagnosticOf(err)?.diagnosticCode === 'COMBINE_OFFSET_INVALID_INPUT',
    );
    assert.throws(
      () => offsetToolBodyForCut(slider, { offset: 0.2, offsetEdges: 'round', roundRadius: badNum }),
      err => kernelDiagnosticOf(err)?.diagnosticCode === 'COMBINE_OFFSET_INVALID_INPUT',
    );
  }
  assert.throws(
    () => offsetToolBodyForCut(slider, { offset: 0.2, offsetEdges: 'round', roundRadius: 0 }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'COMBINE_OFFSET_INVALID_INPUT',
  );
  assert.throws(
    () => offsetToolBodyForCut(slider, { offset: 0.2, offsetFaces: 'invalid' }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'COMBINE_OFFSET_INVALID_INPUT',
  );
  assert.throws(
    () => offsetToolBodyForCut(slider, { offset: 0.2, offsetEdges: 'bevel' }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'COMBINE_OFFSET_INVALID_INPUT',
  );

  // 5. Oversized roundRadius exceeding tool face reach -> COMBINE_OFFSET_ROUND_FAILED
  assert.throws(
    () => offsetToolBodyForCut(slider, { offset: 0.2, offsetEdges: 'round', roundRadius: 20 }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'COMBINE_OFFSET_ROUND_FAILED',
  );
});

test('#3961 multi-hole plate rejects colliding inner loops on negative offset and reports positive sign on hole collapse', () => {
  // 30 x 20 x 10 mm plate with two R=2 mm through-holes centered at (-3, 0) and (+3, 0) (2 mm bridge wall between holes).
  const { brep: plate } = evalSingleBrep([
    { id: 's_plate', kind: 'sketch', profile: 'rectangle', min: [-15, -10], max: [15, 10] },
    { id: 'plate_raw', kind: 'extrude', sketch: 's_plate', height: 10 },
    { id: 's_h1', kind: 'sketch', profile: 'circle', center: [-3, 0], radius: 2 },
    { id: 'h1', kind: 'extrude', sketch: 's_h1', from: -2, height: 14 },
    { id: 's_h2', kind: 'sketch', profile: 'circle', center: [3, 0], radius: 2 },
    { id: 'h2', kind: 'extrude', sketch: 's_h2', from: -2, height: 14 },
    { id: 'cut1', kind: 'difference', target: 'plate_raw', tool: 'h1' },
    { id: 'plate', kind: 'difference', target: 'cut1', tool: 'h2' },
  ]);
  assert.equal(checkBrep(plate, { strict: true }).valid, true);

  // Safe negative offset -0.5 mm: hole radii grow to 2.5 mm (1.0 mm wall remains between holes) -> succeeds cleanly.
  const safeNeg = offsetToolBodyForCut(plate, { offset: -0.5, id: 'plate_safe_neg' });
  assert.equal(safeNeg.modified, true);
  assert.equal(checkBrep(safeNeg.brep, { strict: true }).valid, true);

  // Excessive negative offset -1.5 mm: hole radii grow to 3.5 mm and overlap across X in [-0.5, +0.5] -> COMBINE_OFFSET_TOOL_COLLAPSED.
  assert.throws(
    () => offsetToolBodyForCut(plate, { offset: -1.5, id: 'plate_hole_overlap' }),
    err => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'COMBINE_OFFSET_TOOL_COLLAPSED');
      return true;
    },
  );

  // Positive offset +2.1 mm collapses internal cylindrical holes (out === -1) -> COMBINE_OFFSET_TOOL_COLLAPSED with "positive offset" wording.
  assert.throws(
    () => offsetToolBodyForCut(plate, { offset: 2.1, id: 'plate_hole_pos_collapse' }),
    err => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'COMBINE_OFFSET_TOOL_COLLAPSED');
      assert.match(String(err?.message ?? ''), /positive offset/i);
      return true;
    },
  );
});

test('#3961 offsetFaces: "selected" on single conical half-face expands coaxial cone twin cleanly', () => {
  // Conical frustum (tapered pin): bottom R=6 mm at z=0, top R=3 mm at z=12 mm -> two half-cone faces (#1 and #2).
  const { brep: frustum } = evalSingleBrep([
    {
      id: 's_frustum',
      kind: 'sketch',
      profile: 'polygon',
      points: [[0, 0], [6, 0], [3, 12], [0, 12]],
    },
    { id: 'taperPin', kind: 'revolve', sketch: 's_frustum', axis: { origin: [0, 0], direction: 'y' } },
  ]);
  assert.equal(checkBrep(frustum, { strict: true }).valid, true);

  const coneFaces = frustum.faces.filter(f => f.analytic?.kind === 'cone' || faceGeometry(f).kind === 'other');
  assert.equal(coneFaces.length, 2, `expected 2 conical half-faces on frustum, got ${coneFaces.map(f => f.name).join(', ')}`);
  const firstHalfName = coneFaces[0].name;
  assert.ok(firstHalfName && firstHalfName.includes('#'), `expected split half-face name with '#', got ${firstHalfName}`);

  const offset = 0.2;
  const res = offsetToolBodyForCut(frustum, {
    offset,
    offsetFaces: 'selected',
    facesToOffset: [firstHalfName],
    id: 'frustum_sel_half',
  });
  assert.equal(res.modified, true);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.offsetFaceNames.length, 2, 'coaxial cone twin half-face must be auto-expanded into selectedIds');

  // Exact analytic volume check: caps stay flush at z=0 and z=12 while lateral cone shifts outward by offset / cos(alpha).
  const alpha = Math.atan((6 - 3) / 12);
  const dr = offset / Math.cos(alpha);
  const r0 = 6 + dr;
  const r1 = 3 + dr;
  const expectedVol = (Math.PI * 12 / 3) * (r0 * r0 + r0 * r1 + r1 * r1);
  const actualVol = brepMassProperties(res.brep, 1).volume;
  assert.ok(
    Math.abs(actualVol - expectedVol) < 1e-2,
    `expected offset frustum volume ${expectedVol}, got ${actualVol}`,
  );
});
