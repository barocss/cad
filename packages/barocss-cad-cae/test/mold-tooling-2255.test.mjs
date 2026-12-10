import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeMoldDraftAndUndercuts, extractPartingLines, findOptimalMoldPullDirection } from '../src/index.ts';
import { evaluateCadPart, outputOf } from '@barocss/cad';

function makeDraftedHousingBrep(draftDeg = 5) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15] },
      { id: 'housing', kind: 'extrude', sketch: 'sk', height: 18, draft: draftDeg },
    ],
  });
  return outputOf(snap, 'housing').brep;
}

function makeBlockWithSideHoleAlongX() {
  // 40x30x24 block with a horizontal circular through-bore along X (R=5 at y=0, z=12)
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'skBox', kind: 'sketch', profile: 'rectangle', min: [-20, -15], max: [20, 15] },
      { id: 'box', kind: 'extrude', sketch: 'skBox', height: 24 },
      {
        id: 'skHole',
        kind: 'sketch',
        profile: 'circle',
        plane: { origin: [-25, 0, 12], normal: [1, 0, 0], xAxis: [0, 1, 0] },
        center: [0, 0],
        radius: 5,
      },
      { id: 'hole', kind: 'extrude', sketch: 'skHole', height: 50 },
      { id: 'part', kind: 'difference', target: 'box', tool: 'hole' },
    ],
  });
  return outputOf(snap, 'part').brep;
}

test('Mold Draft & Parting-Line Analysis: 5°-drafted housing has zero undercuts, exact +5° sidewalls, and a closed planar parting loop', () => {
  const brep = makeDraftedHousingBrep(5);
  const report = analyzeMoldDraftAndUndercuts(brep, [0, 0, 1], { minDraftDeg: 2.0 });

  assert.equal(report.straightPullMoldable, true);
  assert.equal(report.undercutFaceIds.length, 0);
  assert.ok(report.undercutAreaMM2 < 1e-6);
  assert.ok(report.insufficientDraftAreaMM2 < 1e-6);

  // 4 drafted sidewalls should each measure ~ +5° (positive draft toward +Z cavity)
  const sidewalls = report.faces.filter((f) => Math.abs(f.meanDraftDeg) < 45);
  assert.equal(sidewalls.length, 4);
  for (const w of sidewalls) {
    assert.equal(w.draftClass, 'positive-draft');
    assert.ok(Math.abs(w.meanDraftDeg - 5) < 0.25, `expected ~5° sidewall draft, got ${w.meanDraftDeg}`);
  }

  // Parting line around base perimeter: 1 closed planar loop of 4 edges, perimeter = 2*(40+30) = 140 mm
  const parting = extractPartingLines(brep, [0, 0, 1]);
  assert.equal(parting.loops.length, 1);
  assert.equal(parting.allLoopsClosed, true);
  assert.equal(parting.isPlanarParting, true);
  assert.ok(parting.maxStepHeightMM < 1e-4);
  assert.ok(Math.abs(parting.totalPartingLengthMM - 140) < 0.2, `expected perimeter ~140 mm, got ${parting.totalPartingLengthMM}`);
});

test('Mold BVH Ray-Occlusion Undercut Analysis & Optimal Pull Direction: detects horizontal side-hole undercut along +Z and auto-selects ±X pull', () => {
  const brep = makeBlockWithSideHoleAlongX();

  // Pulling along +Z: the horizontal X-axis bore creates occluded geometric undercut faces!
  const alongZ = analyzeMoldDraftAndUndercuts(brep, [0, 0, 1], { minDraftDeg: 1.0 });
  assert.equal(alongZ.straightPullMoldable, false, 'horizontal side hole must be flagged as an undercut for +Z pull');
  assert.ok(alongZ.undercutAreaMM2 > 100, `expected substantial bore undercut area, got ${alongZ.undercutAreaMM2}`);
  assert.ok(alongZ.undercutFaceIds.length >= 1);
  assert.ok(alongZ.undercutClusters.length >= 1);

  // Pulling along +X (the bore axis): zero geometric undercuts!
  const alongX = analyzeMoldDraftAndUndercuts(brep, [1, 0, 0], { minDraftDeg: 1.0 });
  assert.equal(alongX.straightPullMoldable, true, 'pulling along the bore axis X must have zero undercuts');
  assert.ok(alongX.undercutAreaMM2 < 1e-4);

  // Automatic optimal pull direction search picks ±X (eliminating all undercuts!)
  const optimalSideHole = findOptimalMoldPullDirection(brep, { minDraftDeg: 1.0 });
  assert.ok(
    Math.abs(optimalSideHole.best.direction[0]) > 0.99,
    `expected optimal pull along ±X, got [${optimalSideHole.best.direction.join(', ')}]`,
  );
  assert.equal(optimalSideHole.best.report.straightPullMoldable, true);

  // On a 5°-drafted housing, optimal pull direction search picks ±Z (zero undercut & zero insufficient draft!)
  const housingBrep = makeDraftedHousingBrep(5);
  const optimalHousing = findOptimalMoldPullDirection(housingBrep, { minDraftDeg: 2.0 });
  assert.ok(
    Math.abs(optimalHousing.best.direction[2]) > 0.99,
    `expected optimal pull along ±Z for drafted housing, got [${optimalHousing.best.direction.join(', ')}]`,
  );
  assert.ok(optimalHousing.best.insufficientDraftAreaMM2 < 1e-6);
});
