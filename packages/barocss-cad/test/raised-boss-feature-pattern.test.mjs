import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, loadCadPart, massPropertiesOf, saveCadPart } from '../dist/index.js';

const docOf = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

function assertStrictSingleSolid(snapshot, expectedVolume, tol = 1e-1) {
  assert.equal(snapshot.outputs.length, 1);
  const out = snapshot.outputs[0];
  assert.equal(out.bodyCount, 1);
  assert.equal(out.brep.bodies.length, 1);
  assert.equal(out.brep.bodies[0].kind, 'solid');
  const rep = checkBrep(out.brep, { strict: true });
  assert.equal(rep.valid, true, rep.issues.join('; '));
  const vol = massPropertiesOf(out).volume;
  assert.ok(Math.abs(vol - expectedVolume) <= tol, `volume ${vol} vs ${expectedVolume}`);
  return out;
}

test('earlier raised-boss union and profile-relief emboss pattern cleanly across linear, rectangular, and circular feature patterns after downstream hole', () => {
  // 1. Cylindrical flange + earlier raised boss (union) + center hole -> circular-feature-pattern targeting earlier union boss
  const flangeSnap = evaluateCadPart(docOf([
    { id: 'sk_base', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 40 },
    { id: 'base', kind: 'extrude', sketch: 'sk_base', height: 10 },
    { id: 'sk_boss', kind: 'sketch', plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [26, 0], radius: 5 },
    { id: 'boss_ext', kind: 'extrude', sketch: 'sk_boss', height: 8 },
    { id: 'boss_union', kind: 'union', target: 'base', tool: 'boss_ext' },
    { id: 'center_hole', kind: 'hole', target: 'boss_union', center: [0, 0], radius: 6 },
    { id: 'pat_circ', kind: 'circular-feature-pattern', target: 'center_hole', source: 'boss_union', axis: 'z', pivot: [0, 0, 0], count: 6, span: 360, full: true },
  ]));
  const expectedFlangeVol = Math.PI * 1600 * 10 - Math.PI * 36 * 10 + 6 * (Math.PI * 25 * 8);
  assertStrictSingleSolid(flangeSnap, expectedFlangeVol, 1e-1);
  assertStrictSingleSolid(loadCadPart(saveCadPart(flangeSnap)), expectedFlangeVol, 1e-1);

  // 2. Plate + earlier rectangular raised boss (union) + downstream hole -> rectangular-feature-pattern targeting earlier union boss
  const rectSnap = evaluateCadPart(docOf([
    { id: 'sk0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [90, 60] },
    { id: 'plate', kind: 'extrude', sketch: 'sk0', height: 8 },
    { id: 'sk1', kind: 'sketch', plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [10, 10], max: [18, 18] },
    { id: 'boss_tool', kind: 'extrude', sketch: 'sk1', height: 6 },
    { id: 'boss1', kind: 'union', target: 'plate', tool: 'boss_tool' },
    { id: 'hole_after', kind: 'hole', target: 'boss1', center: [78, 48], radius: 3 },
    { id: 'rect_pat', kind: 'rectangular-feature-pattern', target: 'hole_after', source: 'boss1', axis: 'x', spacing: 20, count: 3, axis2: 'y', spacing2: 20, count2: 2 },
  ]));
  const expectedRectVol = 90 * 60 * 8 - Math.PI * 9 * 8 + 6 * (8 * 8 * 6);
  assertStrictSingleSolid(rectSnap, expectedRectVol, 1e-2);

  // 3. Profile-relief emboss patterned directly via linear-feature-pattern
  const reliefSnap = evaluateCadPart(docOf([
    { id: 'sk_p', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 30] },
    { id: 'p', kind: 'extrude', sketch: 'sk_p', height: 6 },
    { id: 'sk_emb', kind: 'sketch', profile: 'rectangle', min: [9, 11], max: [15, 19] },
    { id: 'emb', kind: 'profile-relief', target: 'p', faces: ['p.top'], sketches: ['sk_emb'], depth: 3, mode: 'emboss' },
    { id: 'lin_emb', kind: 'linear-feature-pattern', target: 'emb', axis: 'x', spacing: 16, count: 4 },
  ]));
  const expectedReliefVol = 80 * 30 * 6 + 4 * (6 * 8 * 3);
  assertStrictSingleSolid(reliefSnap, expectedReliefVol, 1e-2);
});
