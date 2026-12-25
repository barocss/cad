import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf, massPropertiesOf, checkOutput, checkBrep, reevaluate, saveCadPart, loadCadPart, CadPartError, fullRoundFillet, analyzeFullRoundFillet, brepMassProperties, transformBrep } from '../dist/index.js';

// Full round (a face fillet). Expectations come from the inputs: a top W wide and L long rounded to a half
// cylinder of radius W/2 loses L·W²(4 − π)/8 mm³; nothing below the round changes.
const doc = (features, parameters = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });
const taken = (L, W) => L * W * W * (4 - Math.PI) / 8;
const plate = [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }, { id: 'p', kind: 'extrude', sketch: 's', height: 4 }];
const volumeOf = (features, id, parameters) => massPropertiesOf(outputOf(evaluateCadPart(doc(features, parameters)), id)).volume;
const refused = (features, code, pattern) => assert.throws(() => evaluateCadPart(doc(features)), e => e instanceof CadPartError && (e.details?.category ?? e.code) === code && pattern.test(e.message));

test('full round: a standalone wall\'s top becomes a half cylinder, its volume exact and its B-rep valid', () => {
  const wall = [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 6] }, { id: 'w', kind: 'extrude', sketch: 's', height: 20 }];
  const snap = evaluateCadPart(doc([...wall, { id: 'fr', kind: 'full-round', target: 'w', faces: ['w.top'] }])), out = outputOf(snap, 'fr');
  const want = 40 * (6 * 17 + Math.PI * 9 / 2);
  assert.ok(Math.abs(massPropertiesOf(out).volume - want) <= 1e-9 * want, `volume ${massPropertiesOf(out).volume} vs ${want}`);
  const check = checkOutput(out); assert.equal(check.valid, true); assert.equal(check.counts.faces, 6);
  const names = out.brep.faces.map(f => f.name);
  assert.ok(names.includes('fr.round0')); assert.ok(!names.includes('w.top'), 'the top is gone');
  // The round meets the sides at z = 20 − 3 and reaches z = 20 only along its middle line (y = 3).
  const high = out.brep.vertices.map(v => v.point).filter(q => q[2] > 17 + 1e-9);
  assert.ok(high.length && high.every(q => Math.abs(q[2] - 20) <= 1e-12 && Math.abs(q[1] - 3) <= 1e-12), 'only the crest above the tangent height');
});

test('full round: a rib on a plate along X and along Y; the plate is untouched', () => {
  const alongX = [...plate, { id: 'r', kind: 'rib', target: 'p', min: [5, 12, 3], max: [35, 18, 20] }];
  const alongY = [...plate, { id: 'r', kind: 'rib', target: 'p', min: [17, 3, 3], max: [23, 27, 20] }];
  for (const [ribbed, L] of [[alongX, 30], [alongY, 24]]) {
    const before = volumeOf(ribbed, 'r'), after = volumeOf([...ribbed, { id: 'fr', kind: 'full-round', target: 'r', faces: ['r.top'] }], 'fr');
    assert.ok(Math.abs(before - after - taken(L, 6)) <= 1e-9 * before, `took ${before - after} vs ${taken(L, 6)}`);
  }
  // The longer side is the default; naming it gives the same body.
  const named = volumeOf([...alongY, { id: 'fr', kind: 'full-round', target: 'r', faces: ['r.top'], along: 'y' }], 'fr');
  assert.ok(Math.abs(named - volumeOf([...alongY, { id: 'fr', kind: 'full-round', target: 'r', faces: ['r.top'] }], 'fr')) <= 1e-9);
});

test('full round: two rib tops at once, each by its own width', () => {
  const two = [...plate, { id: 'a', kind: 'rib', target: 'p', min: [5, 4, 3], max: [35, 10, 20] }, { id: 'b', kind: 'rib', target: 'a', min: [5, 20, 3], max: [35, 24, 12] }];
  const before = volumeOf(two, 'b'), out = outputOf(evaluateCadPart(doc([...two, { id: 'fr', kind: 'full-round', target: 'b', faces: ['a.top', 'b.top'] }])), 'fr');
  assert.ok(Math.abs(before - massPropertiesOf(out).volume - taken(30, 6) - taken(30, 4)) <= 1e-9 * before);
  assert.deepEqual(out.brep.faces.map(f => f.name).filter(n => n.startsWith('fr.')).sort(), ['fr.round0', 'fr.round1']);
  assert.equal(checkOutput(out).valid, true);
});

test('full round: follows an upstream edit of the rib, and survives save and open', () => {
  const ribbed = [...plate, { id: 'r', kind: 'rib', target: 'p', min: [5, 12, 3], max: [35, { parameter: 'top' }, 20] }, { id: 'fr', kind: 'full-round', target: 'r', faces: ['r.top'] }];
  const snap = evaluateCadPart(doc(ribbed, { top: 18 })), wider = reevaluate(snap, { parameters: { top: 20 } });
  const ribOnly = (top) => volumeOf(ribbed.slice(0, 3), 'r', { top });
  assert.ok(Math.abs(ribOnly(20) - massPropertiesOf(outputOf(wider, 'fr')).volume - taken(30, 8)) <= 1e-9 * ribOnly(20), 'the 8 mm wide rib is rounded by r 4');
  const reopened = loadCadPart(saveCadPart(snap));
  assert.deepEqual(reopened.document, snap.document); assert.equal(massPropertiesOf(outputOf(reopened, 'fr')).volume, massPropertiesOf(outputOf(snap, 'fr')).volume);
});

test('full round: refused for faces it does not take, with the reason', () => {
  const ribbed = [...plate, { id: 'r', kind: 'rib', target: 'p', min: [5, 12, 3], max: [35, 18, 20] }];
  const on = (faces, extra = {}) => [...ribbed, { id: 'fr', kind: 'full-round', target: 'r', faces, ...extra }];
  // r.side0 (facing -Y, 30 x 16) has its bottom meeting the plate -> sides not clear
  refused(on(['r.side0']), 'GEOMETRY', /\[FULL_ROUND_NOT_CLEAR\]/);
  // Non-planar cylindrical face is refused cleanly
  const cyl = [{ id: 'cs', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 }, { id: 'c', kind: 'extrude', sketch: 'cs', height: 20 }];
  refused([...cyl, { id: 'fr', kind: 'full-round', target: 'c', faces: ['c.side0'] }], 'CAPABILITY', /\[FULL_ROUND_FACE\] c\.side0 is not a planar face/);
  // Non-rectangular planar face (triangle) is refused cleanly
  const tri = [{ id: 'ts', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [10, 15]] }, { id: 't', kind: 'extrude', sketch: 'ts', height: 10 }];
  refused([...tri, { id: 'fr', kind: 'full-round', target: 't', faces: ['t.top'] }], 'CAPABILITY', /\[FULL_ROUND_FACE\] t\.top is not a rectangle/);
  refused(on(['p.top']), 'CAPABILITY', /\[FULL_ROUND_FACE\] p\.top has holes/);
  refused(on(['nope']), 'REFERENCE', /no face nope/);
  // Across its 30 mm length the radius is 15: the 17 mm sides hold it; a rib standing 8 above the plate does not.
  const before = volumeOf(ribbed, 'r'); assert.ok(Math.abs(before - volumeOf(on(['r.top'], { along: 'y' }), 'fr') - taken(6, 30)) <= 1e-9 * before);
  const low = [...plate, { id: 'r', kind: 'rib', target: 'p', min: [5, 12, 3], max: [35, 18, 12] }, { id: 'fr', kind: 'full-round', target: 'r', faces: ['r.top'], along: 'y' }];
  refused(low, 'GEOMETRY', /\[FULL_ROUND_NOT_CLEAR\] the full round of r\.top/);
  // A plate 30 wide and 4 thick: the round would need 15 mm of side.
  refused([...plate, { id: 'fr', kind: 'full-round', target: 'p', faces: ['p.top'] }], 'GEOMETRY', /\[FULL_ROUND_NOT_CLEAR\]/);
  // Open sides: a rib standing 2 above the plate (the r 3 round would groove the plate), a neighbour 1 mm away.
  refused([...plate, { id: 'r', kind: 'rib', target: 'p', min: [5, 12, 3], max: [35, 18, 6] }, { id: 'fr', kind: 'full-round', target: 'r', faces: ['r.top'] }], 'GEOMETRY', /\[FULL_ROUND_NOT_CLEAR\] .*material stands beside it/);
  refused([...ribbed, { id: 'n', kind: 'rib', target: 'r', min: [5, 19, 3], max: [35, 21, 20] }, { id: 'fr', kind: 'full-round', target: 'n', faces: ['r.top'] }], 'GEOMETRY', /material stands beside it/);
  refused(on([]), 'INPUT', /faces must list 1 to 64 distinct face names/);
  refused(on(['r.top', 'r.top']), 'INPUT', /distinct/);
  refused(on(['r.top'], { along: 'z' }), 'INPUT', /along must be x or y/);
});

test('full round (#5465): supports -Z downward lug and +-X / +-Y horizontal side faces with exact volume and strict B-Rep', () => {
  // 40 (X) x 6 (Y) x 20 (Z) block:
  // - w.bottom faces -Z (40 x 6, L=40, W=6, r=3 <= 20)
  // - w.side0 faces -Y (40 x 20 -> wait: depth across Y is 6, so along X needs r=10 > 6; use a 40 x 24 x 8 block for +-Y and 24 x 40 x 8 for +-X)
  const downWall = [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 6] }, { id: 'w', kind: 'extrude', sketch: 's', height: 20 }];
  const downSnap = evaluateCadPart(doc([...downWall, { id: 'fr', kind: 'full-round', target: 'w', faces: ['w.bottom'] }]));
  const downOut = outputOf(downSnap, 'fr');
  const downWant = 40 * 6 * 20 - taken(40, 6);
  assert.ok(Math.abs(massPropertiesOf(downOut).volume - downWant) <= 1e-9 * downWant, `-Z volume ${massPropertiesOf(downOut).volume} vs ${downWant}`);
  assert.equal(checkBrep(downOut.brep, { strict: true }).valid, true);
  assert.ok(!downOut.brep.faces.some(f => f.name === 'w.bottom'), '-Z face consumed');
  assert.ok(downOut.brep.faces.some(f => f.name === 'fr.round0'), '-Z round face named');

  // Horizontal side faces on a 24 (X) x 24 (Y) x 6 (Z) lug:
  // side0 (-Y), side1 (+X), side2 (+Y), side3 (-X) are all 24 x 6 (L=24, W=6, r=3 <= 24 depth)
  const lug = [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [24, 24] }, { id: 'w', kind: 'extrude', sketch: 's', height: 6 }];
  const lugBaseVol = 24 * 24 * 6;
  const lugWant = lugBaseVol - taken(24, 6);
  for (const [faceName, label] of [['w.side0', '-Y'], ['w.side1', '+X'], ['w.side2', '+Y'], ['w.side3', '-X']]) {
    const snap = evaluateCadPart(doc([...lug, { id: 'fr', kind: 'full-round', target: 'w', faces: [faceName] }]));
    const out = outputOf(snap, 'fr');
    const vol = massPropertiesOf(out).volume;
    assert.ok(Math.abs(vol - lugWant) <= 1e-9 * lugWant, `${label} (${faceName}) volume ${vol} vs ${lugWant}`);
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true, `${label} strict B-Rep valid`);
    assert.ok(!out.brep.faces.some(f => f.name === faceName), `${label} center face consumed`);
  }

  // Multi-orientation batch: round +X and -X opposite ends in one full-round feature
  const bothEnds = outputOf(evaluateCadPart(doc([...lug, { id: 'fr', kind: 'full-round', target: 'w', faces: ['w.side1', 'w.side3'] }])), 'fr');
  const bothWant = lugBaseVol - 2 * taken(24, 6);
  assert.ok(Math.abs(massPropertiesOf(bothEnds).volume - bothWant) <= 1e-9 * bothWant, `both ends volume ${massPropertiesOf(bothEnds).volume} vs ${bothWant}`);
  assert.equal(checkBrep(bothEnds.brep, { strict: true }).valid, true);
});

test('full round (#5465): tilted off-origin rib (normal = [-0.8, 0, 0.6]) succeeds in both part evaluator and fullRoundFillet kernel API', () => {
  // Rotate a 30 (X) x 6 (Y) x 16 (Z) rib around Y by -atan2(0.8, 0.6) so its +Z top normal becomes [-0.8, 0, 0.6],
  // then translate off-origin to [15, -20, 7].
  const angleDeg = -Math.atan2(0.8, 0.6) * (180 / Math.PI);
  const tilted = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 6] },
    { id: 'w', kind: 'extrude', sketch: 's', height: 16 },
    { id: 'rot', kind: 'rotate', target: 'w', axis: 'y', angle: angleDeg },
    { id: 'mv', kind: 'translate', target: 'rot', offset: [15, -20, 7] },
  ];
  const baseVol = 30 * 6 * 16;
  const want = baseVol - taken(30, 6);
  const snap = evaluateCadPart(doc([...tilted, { id: 'fr', kind: 'full-round', target: 'mv', faces: ['w.top'] }]));
  const out = outputOf(snap, 'fr');
  const vol = massPropertiesOf(out).volume;
  assert.ok(Math.abs(vol - want) <= 1e-8 * want, `tilted part volume ${vol} vs ${want}`);
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true, 'tilted part strict B-Rep valid');
  assert.ok(!out.brep.faces.some(f => f.name === 'w.top'), 'tilted center face consumed');
  assert.ok(out.brep.faces.some(f => f.name === 'fr.round0'), 'tilted round face named');

  // Verify direct kernel analyzeFullRoundFillet & fullRoundFillet on the same tilted off-origin B-Rep
  const tiltedBase = outputOf(evaluateCadPart(doc(tilted)), 'mv').brep;
  const analysis = analyzeFullRoundFillet(tiltedBase, {
    sideFaceA: 'w.side0',
    centerFace: 'w.top',
    sideFaceB: 'w.side2',
  });
  assert.equal(analysis.feasible, true, `analysis should be feasible: ${analysis.reason}`);
  assert.ok(Math.abs(analysis.minRadiusMM - 3) <= 1e-6, `radius ${analysis.minRadiusMM} vs 3`);
  const kernelRes = fullRoundFillet(tiltedBase, {
    sideFaceA: 'w.side0',
    centerFace: 'w.top',
    sideFaceB: 'w.side2',
  });
  assert.equal(kernelRes.centerFaceConsumed, true);
  assert.equal(checkBrep(kernelRes.brep, { strict: true }).valid, true);
  const kernelVol = brepMassProperties(kernelRes.brep, 1).volume;
  assert.ok(Math.abs(kernelVol - want) <= 1e-6 * want, `kernel tilted volume ${kernelVol} vs ${want}`);

  // Also test transformBrep directly with exact R mapping +Z -> [-0.8, 0, 0.6] (det = +1)
  const rawRib = outputOf(evaluateCadPart(doc(tilted.slice(0, 2))), 'w').brep;
  const exactTilted = transformBrep(rawRib, {
    matrix: [0.6, 0, -0.8, 0, 1, 0, 0.8, 0, 0.6],
    offset: [11, -7, 13],
  });
  const exactRes = fullRoundFillet(exactTilted, {
    sideFaceA: 'w.side0',
    centerFace: 'w.top',
    sideFaceB: 'w.side2',
  });
  assert.equal(exactRes.centerFaceConsumed, true);
  assert.equal(checkBrep(exactRes.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(exactRes.brep, 1).volume - want) <= 1e-6 * want);
});
