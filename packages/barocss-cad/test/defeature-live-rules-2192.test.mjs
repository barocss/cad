import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  outputOf,
  checkBrep,
  brepMassProperties,
  defeatureBrep,
  previewDefeature,
  recognizeLiveRules,
  expandFaceSelectionByLiveRules,
} from '../dist/index.js';

function evalPart(features, outputId) {
  const snap = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  const out = outputOf(snap, outputId);
  assert.ok(out && out.brep, `expected brep for ${outputId}`);
  return out.brep;
}

function makeMountingPlateFeatures() {
  // 80 x 60 x 12 plate with:
  // - 1 large central shaft bore (D = 20 mm) -> should SURVIVE maxDiameterMM: 10
  // - 4 small M6 mounting holes (D = 6 mm) at corners (±28, ±20) -> should be REMOVED
  // - 2 small cosmetic edge fillets (R = 2 mm) -> should be REMOVED
  return [
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[-40, -30], [40, -30], [40, 30], [-40, 30]] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'bore', kind: 'hole', target: 'plate', center: [0, 0], radius: 10 },
    { id: 'h1', kind: 'hole', target: 'bore', center: [-28, -20], radius: 3 },
    { id: 'h2', kind: 'hole', target: 'h1', center: [28, -20], radius: 3 },
    { id: 'h3', kind: 'hole', target: 'h2', center: [28, 20], radius: 3 },
    { id: 'h4', kind: 'hole', target: 'h3', center: [-28, 20], radius: 3 },
    { id: 'fil', kind: 'fillet', target: 'h4', edges: ['plate.side0|plate.top', 'plate.side2|plate.top'], radius: 2 },
  ];
}

test('defeatureBrep: removes small holes & fillets below thresholds while preserving main bore and keepFaces', () => {
  const plateBrep = evalPart(makeMountingPlateFeatures(), 'fil');
  assert.equal(checkBrep(plateBrep).valid, true);

  // 1. Dry-run preview must not mutate geometry and must list candidates accurately
  const preview = previewDefeature(plateBrep, {
    removeHoles: { maxDiameter: 10 },
    removeFillets: { maxRadius: 3 },
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.facesBefore, preview.facesAfter);
  assert.ok(preview.removed.length >= 6, `expected >= 6 preview candidates (4 holes + 2 fillets), got ${preview.removed.length}`);

  // 2. Execute full defeature with one M6 hole protected via keepFaces!
  const h1Face = plateBrep.faces.find(f => f.name?.startsWith('h1.'))?.name;
  assert.ok(h1Face, 'expected h1 hole face');
  const res = defeatureBrep(plateBrep, {
    id: 'fea_prep',
    removeHoles: { maxDiameter: 10 },
    removeFillets: { maxRadius: 3 },
    keepFaces: [h1Face],
  });

  assert.equal(res.valid, true, 'defeatured B-rep must be valid');
  assert.ok(res.facesAfter < res.facesBefore, `expected face reduction: ${res.facesBefore} -> ${res.facesAfter}`);
  assert.ok(res.removed.filter(r => r.kind === 'fillet').length === 2, 'both R2 fillets must be removed');
  assert.ok(res.removed.filter(r => r.kind === 'through-hole').length === 3, '3 unprotected M6 holes must be removed');
  assert.ok(res.skipped.some(s => s.reason === 'protected-face'), 'h1 must be skipped as protected-face');
  assert.ok(res.skipped.some(s => s.reason === 'above-threshold'), 'D20 central bore must be skipped as above-threshold');

  // Verify exact resulting volume = box - D20 bore - 1 kept D6 hole!
  const expectedVol = 80 * 60 * 12 - Math.PI * 100 * 12 - Math.PI * 9 * 12;
  assert.ok(
    Math.abs(res.volumeAfterMM3 - expectedVol) < 1e-1,
    `defeatured volume ${res.volumeAfterMM3} vs expected ${expectedVol}`,
  );

  // 3. Also test declarative kind: 'defeature' inside evaluateCadPart (removing all 4 small holes + 2 fillets -> clean 7-face block with D20 bore!)
  const cleanBrep = evalPart([
    ...makeMountingPlateFeatures(),
    { id: 'clean', kind: 'defeature', target: 'fil', removeHoles: { maxDiameter: 10 }, removeFillets: { maxRadius: 3 } },
  ], 'clean');
  assert.equal(checkBrep(cleanBrep).valid, true);
  assert.equal(cleanBrep.faces.length, 8, '6 box faces + 2 half-cylinder faces for central bore = 8 faces');
  const expectedCleanVol = 80 * 60 * 12 - Math.PI * 100 * 12;
  assert.ok(Math.abs(brepMassProperties(cleanBrep, 1).volume - expectedCleanVol) < 1e-1);
});

test('Siemens NX Live Rules: recognizes equal-radius bolt patterns, symmetric faces, parallel-offset thickness, and tangent chains', () => {
  const plateBrep = evalPart(makeMountingPlateFeatures(), 'fil');

  // 1. Seed on one M6 hole -> recognizes ALL 3 sibling equal-radius M6 holes AND symmetric partners across X=0 / Y=0!
  const h1Face = plateBrep.faces.find(f => f.name?.startsWith('h1.'))?.name;
  assert.ok(h1Face);
  const holeRules = recognizeLiveRules(plateBrep, [h1Face]);
  const siblingHoleFeatures = new Set(holeRules.byKind.equalRadius.map(n => n.split('.')[0]));
  assert.equal(siblingHoleFeatures.size, 3, `expected 3 sibling equal-radius M6 holes, got ${[...siblingHoleFeatures].join(',')}`);
  assert.ok(holeRules.byKind.symmetric.length >= 2, 'corner hole must find symmetric holes across X=0 and Y=0');

  const expandedHoles = expandFaceSelectionByLiveRules(plateBrep, [h1Face], { equalRadius: true });
  const allHoleFeatures = new Set(expandedHoles.map(n => n.split('.')[0]));
  assert.equal(allHoleFeatures.size, 4, 'expanding by equalRadius selects all 4 M6 holes');

  // 2. Seed on top face -> recognizes parallel-offset bottom face (thickness = 12 mm) AND tangent-connected fillets!
  const topRules = recognizeLiveRules(plateBrep, ['plate.top']);
  const bottomRel = topRules.relations.find(r => r.kind === 'parallel-offset' && r.relatedFace === 'plate.bottom');
  assert.ok(bottomRel, 'top face must recognize parallel-offset bottom face');
  assert.ok(Math.abs(bottomRel.thicknessMM - 12) < 1e-4, `detected plate thickness ${bottomRel.thicknessMM} vs 12`);
  assert.ok(topRules.byKind.tangentChain.length >= 2, 'top face must detect tangent-connected edge fillets');

  // 3. Seed on left wall -> recognizes right wall as symmetric across X=0
  const sideRules = recognizeLiveRules(plateBrep, ['plate.side1']);
  assert.ok(sideRules.byKind.symmetric.includes('plate.side3'), 'opposite side wall must be recognized as symmetric');
});
