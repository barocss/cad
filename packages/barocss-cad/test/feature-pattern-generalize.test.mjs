import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blindDrillPointHeight,
  checkBrep,
  evaluateCadPart,
  loadCadPart,
  massPropertiesOf,
  reevaluate,
  saveCadPart,
} from '../dist/index.js';

const docOf = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

const near = (actual, expected, tol = 1e-6, label = '') => assert.ok(
  Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)),
  `${label ? `${label}: ` : ''}${actual} vs ${expected}`,
);

function strictOutput(snapshot, expectedVolume, expectedGenus) {
  assert.equal(snapshot.outputs.length, 1);
  const out = snapshot.outputs[0];
  assert.equal(out.bodyCount, 1);
  const brep = out.brep;
  assert.equal(brep.bodies.length, 1);
  assert.equal(brep.bodies[0].kind, 'solid');
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, `strict checkBrep failed: ${report.issues.join('; ')}`);
  if (expectedGenus !== undefined) {
    assert.equal(report.topology.length, 1);
    assert.equal(report.topology[0].genus, expectedGenus, `genus mismatch: ${report.topology[0].genus} vs ${expectedGenus}`);
  }
  const volume = massPropertiesOf(out).volume;
  near(volume, expectedVolume, 1e-6, 'volume');
  return { out, brep, volume };
}

test('native hole features (through, blind countersink, blind drill, coaxial counterbore) qualify across linear, rectangular, fill, and curve patterns', () => {
  const plateVol = 80 * 40 * 10;
  // 1) Through hole across linear, rectangular, fill, and curve feature patterns
  const throughSeed = [
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 10 },
    { id: 'hole1', kind: 'hole', target: 'plate', center: [12, 12], radius: 3 },
  ];
  const holeVol = Math.PI * 9 * 10;

  const linear = evaluateCadPart(docOf([
    ...throughSeed,
    { id: 'pat', kind: 'linear-feature-pattern', target: 'hole1', axis: 'x', spacing: 18, count: 4 },
  ]));
  const linRes = strictOutput(linear, plateVol - 4 * holeVol, 4);
  assert.equal(linRes.out.diagnostics, undefined);
  assert.equal(linRes.out.id, 'pat');
  assert.ok(linRes.brep.faces.some(f => f.name?.includes('@1')));
  assert.ok(linRes.brep.faces.some(f => f.name?.includes('@3')));
  const linReloaded = loadCadPart(saveCadPart(linear));
  strictOutput(linReloaded, plateVol - 4 * holeVol, 4);

  const rect = evaluateCadPart(docOf([
    ...throughSeed,
    { id: 'pat', kind: 'rectangular-feature-pattern', target: 'hole1', axis: 'x', spacing: 18, count: 3, axis2: 'y', spacing2: 16, count2: 2 },
  ]));
  strictOutput(rect, plateVol - 6 * holeVol, 6);

  const fill = evaluateCadPart(docOf([
    ...throughSeed,
    {
      id: 'pat',
      kind: 'fill-feature-pattern',
      target: 'hole1',
      // Mask skips (2, 1) -> keeps (0,0) original + (1,0), (2,0), (0,1), (1,1) = 5 holes total.
      region: { points: [[5, 5], [60, 5], [60, 22], [38, 22], [38, 36], [5, 36]] },
      anchor: [12, 12],
      spacing: 18,
      count: 3,
      spacing2: 16,
      count2: 2,
    },
  ]));
  const fillRes = strictOutput(fill, plateVol - 5 * holeVol, 5);
  assert.equal(fillRes.out.diagnostics, undefined);

  const curve = evaluateCadPart(docOf([
    ...throughSeed,
    {
      id: 'pat',
      kind: 'curve-feature-pattern',
      target: 'hole1',
      path: { degree: 1, knots: [0, 0, 1, 2, 2], controlPoints: [[0, 0, 0], [36, 0, 0], [36, 20, 0]], weights: [1, 1, 1] },
      spacing: 18,
      count: 4,
    },
  ]));
  const curveRes = strictOutput(curve, plateVol - 4 * holeVol, 4);
  assert.equal(curveRes.out.diagnostics, undefined);

  // 2) Blind countersunk hole (multi-step tool: cylinder + cone)
  const cskR = 5, r = 3, tCone = cskR - r, blindDepth = 7;
  const cskPerHole = Math.PI * r * r * blindDepth + (Math.PI * tCone * tCone * (cskR + 2 * r)) / 3;
  const cskSnap = evaluateCadPart(docOf([
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 12 },
    { id: 'cskHole', kind: 'hole', target: 'plate', center: [14, 20], radius: r, depth: blindDepth, countersink: cskR * 2 },
    { id: 'pat', kind: 'linear-feature-pattern', target: 'cskHole', axis: 'x', spacing: 18, count: 3 },
  ]));
  strictOutput(cskSnap, 80 * 40 * 12 - 3 * cskPerHole, 0);

  // 3) Coaxial counterbore (pilot hole + coaxial counterbore hole patterned together)
  const cbSnap = evaluateCadPart(docOf([
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 12 },
    { id: 'pilot', kind: 'hole', target: 'plate', center: [15, 20], radius: 3 },
    { id: 'cbore', kind: 'hole', target: 'pilot', center: [15, 20], radius: 5, depth: 3 },
    { id: 'pat', kind: 'linear-feature-pattern', target: 'cbore', axis: 'x', spacing: 20, count: 3 },
  ]));
  const cbVol = Math.PI * 9 * 12 + Math.PI * (25 - 9) * 3;
  strictOutput(cbSnap, 80 * 40 * 12 - 3 * cbVol, 3);

  // 4) Blind drill hole (118-degree conical tip)
  const dr = 3, dd = 6, tipH = blindDrillPointHeight(dr);
  const drillVol = Math.PI * dr * dr * dd + (Math.PI * dr * dr * tipH) / 3;
  const drillSnap = evaluateCadPart(docOf([
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 12 },
    { id: 'drill', kind: 'blind-drill-hole', target: 'plate', face: 'plate.top', center: [15, 20], radius: dr, depth: dd },
    { id: 'pat', kind: 'linear-feature-pattern', target: 'drill', axis: 'x', spacing: 20, count: 3 },
  ]));
  strictOutput(drillSnap, 80 * 40 * 12 - 3 * drillVol, 0);
});

test('union boss and detail features qualify across linear, rectangular, fill, and curve patterns with strict B-rep', () => {
  const plateVol = 80 * 40 * 10;
  const bossVol = 8 * 10 * 6;
  const bossSeed = [
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 10 },
    { id: 'bossSk', kind: 'sketch', profile: 'rectangle', min: [8, 10], max: [16, 20] },
    { id: 'boss', kind: 'extrude', sketch: 'bossSk', from: 10, height: 6 },
    { id: 'joined', kind: 'union', target: 'plate', tool: 'boss' },
  ];

  // Linear + parameter reevaluation + save/load
  const linDoc = docOf([
    ...bossSeed,
    { id: 'pat', kind: 'linear-feature-pattern', target: 'joined', axis: 'x', spacing: { parameter: 'sp' }, count: 4 },
  ], { sp: 18 });
  const linSnap = evaluateCadPart(linDoc);
  const linOut = strictOutput(linSnap, plateVol + 4 * bossVol, 0);
  assert.equal(linOut.out.diagnostics, undefined);
  const edited = reevaluate(linSnap, { parameters: { sp: 16 } });
  strictOutput(edited, plateVol + 4 * bossVol, 0);
  strictOutput(loadCadPart(saveCadPart(linSnap)), plateVol + 4 * bossVol, 0);

  // Fill feature pattern on union boss
  const fillSnap = evaluateCadPart(docOf([
    ...bossSeed,
    {
      id: 'pat',
      kind: 'fill-feature-pattern',
      target: 'joined',
      region: { points: [[5, 5], [75, 5], [75, 22], [35, 22], [35, 36], [5, 36]] },
      anchor: [12, 15],
      spacing: 18,
      count: 3,
      spacing2: 14,
      count2: 2,
    },
  ]));
  // Eligible cells inside L-mask: (0,0) [seed] + (1,0), (2,0), (0,1), (1,1) -> 5 bosses total.
  strictOutput(fillSnap, plateVol + 5 * bossVol, 0);

  // Curve feature pattern on union boss
  const curveSnap = evaluateCadPart(docOf([
    ...bossSeed,
    {
      id: 'pat',
      kind: 'curve-feature-pattern',
      target: 'joined',
      path: { degree: 1, knots: [0, 0, 1, 2, 2], controlPoints: [[0, 0, 0], [36, 0, 0], [36, 20, 0]], weights: [1, 1, 1] },
      spacing: 18,
      count: 4,
    },
  ]));
  strictOutput(curveSnap, plateVol + 4 * bossVol, 0);

  // Rib and mounting-boss features
  const ribSnap = evaluateCadPart(docOf([
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 10 },
    { id: 'rib1', kind: 'rib', target: 'plate', min: [8, 10, 8], max: [14, 30, 16] },
    { id: 'pat', kind: 'linear-feature-pattern', target: 'rib1', axis: 'x', spacing: 18, count: 3 },
  ]));
  strictOutput(ribSnap, plateVol + 3 * (6 * 20 * 6), 0);
});

test('zero-effect off-plane axis patterns on non-XY bodies emit clear warning diagnostics while maintaining strict B-rep', () => {
  const yz = { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] };
  const basePlate = [
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: yz },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 15 },
    { id: 'cutSk', kind: 'sketch', profile: 'rectangle', min: [8, 10], max: [14, 20], plane: yz },
    { id: 'cutter', kind: 'extrude', sketch: 'cutSk', from: -2, height: 20 },
    { id: 'cut', kind: 'difference', target: 'plate', tool: 'cutter' },
  ];

  // Valid in-plane YZ pattern (axis='y') removes additional material cleanly with zero warnings
  const validYz = evaluateCadPart(docOf([
    ...basePlate,
    { id: 'pat', kind: 'linear-feature-pattern', target: 'cut', axis: 'y', spacing: 14, count: 3 },
  ]));
  const validRes = strictOutput(validYz, 22500 - 3 * 900, 3);
  assert.equal(validRes.out.diagnostics, undefined);

  // Zero-effect off-plane linear pattern (axis='x' moves copies off YZ plate thickness)
  const offLinear = evaluateCadPart(docOf([
    ...basePlate,
    { id: 'pat', kind: 'linear-feature-pattern', target: 'cut', axis: 'x', spacing: 14, count: 3 },
  ]));
  const offLinRes = strictOutput(offLinear, 21600, 1);
  assert.ok(offLinRes.out.diagnostics?.length, 'expected FEATURE_PATTERN_NO_EFFECT diagnostic');
  assert.equal(offLinRes.out.diagnostics[0].code, 'FEATURE_PATTERN_NO_EFFECT');
  assert.equal(offLinRes.out.diagnostics[0].warning, true);
  assert.match(offLinRes.out.diagnostics[0].message, /zero volume change/i);

  // Zero-effect off-plane curve pattern on YZ hole along X axis
  const offCurve = evaluateCadPart(docOf([
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: yz },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 15 },
    { id: 'yzHole', kind: 'hole', target: 'plate', axis: 'x', center: [15, 15], radius: 3 },
    {
      id: 'pat',
      kind: 'curve-feature-pattern',
      target: 'yzHole',
      path: { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [40, 0, 0]], weights: [1, 1] },
      spacing: 14,
      count: 3,
    },
  ]));
  const offCurveRes = strictOutput(offCurve, 22500 - Math.PI * 9 * 15, 1);
  assert.equal(offCurveRes.out.diagnostics?.[0]?.code, 'FEATURE_PATTERN_NO_EFFECT');

  // Zero-effect fill pattern whose candidate grid yields 0 mask placements on a YZ cut
  const offFill = evaluateCadPart(docOf([
    ...basePlate,
    {
      id: 'pat',
      kind: 'fill-feature-pattern',
      target: 'cut',
      region: { points: [[100, 100], [130, 100], [130, 130], [100, 130]] },
      anchor: [0, 0],
      spacing: 12,
      count: 3,
      spacing2: 12,
      count2: 2,
    },
  ]));
  const offFillRes = strictOutput(offFill, 21600, 1);
  assert.equal(offFillRes.out.diagnostics?.[0]?.code, 'FEATURE_PATTERN_NO_EFFECT');

  // Disjoint additive union copies floating off a YZ plate along X emit disjoint warning while staying valid B-rep
  const offUnion = evaluateCadPart(docOf([
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30], plane: yz },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 15 },
    { id: 'bossSk', kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [20, 20], plane: yz },
    { id: 'boss', kind: 'extrude', sketch: 'bossSk', from: 15, height: 6 },
    { id: 'joined', kind: 'union', target: 'plate', tool: 'boss' },
    { id: 'pat', kind: 'linear-feature-pattern', target: 'joined', axis: 'x', spacing: 14, count: 3 },
  ]));
  assert.equal(offUnion.outputs.length, 1);
  assert.equal(offUnion.outputs[0].bodyCount, 3);
  assert.equal(checkBrep(offUnion.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(offUnion.outputs[0].diagnostics?.[0]?.code, 'FEATURE_PATTERN_DISJOINT_COPIES');
});

test('#1211: earlier raised-boss union and profile-relief sources pattern cleanly after downstream fillet/hole across linear, rectangular, and circular patterns', () => {
  const plateVol = 100 * 80 * 10;
  const bossVol = 8 * 8 * 6;
  const holeVol = Math.PI * 9 * 10;

  // Base plate + raised boss union + downstream hole
  const bossThenHole = [
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [-50, -40], max: [50, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 10 },
    { id: 'bossSk', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [-32, -22] },
    { id: 'boss', kind: 'extrude', sketch: 'bossSk', from: 10, height: 6 },
    { id: 'u1', kind: 'union', target: 'plate', tool: 'boss' },
    { id: 'h1', kind: 'hole', target: 'u1', face: 'plate.top', center: [35, 25], radius: 3, depth: 10 },
  ];

  // Linear pattern of earlier union boss after downstream hole
  const linSnap = evaluateCadPart(docOf([
    ...bossThenHole,
    { id: 'pat', kind: 'linear-feature-pattern', target: 'h1', source: 'u1', axis: 'x', spacing: 18, count: 3 },
  ]));
  strictOutput(linSnap, plateVol + 3 * bossVol - holeVol, 1);

  // Rectangular pattern of earlier union boss after downstream hole
  const rectSnap = evaluateCadPart(docOf([
    ...bossThenHole,
    { id: 'pat', kind: 'rectangular-feature-pattern', target: 'h1', source: 'u1', axis: 'x', spacing: 18, count: 2, axis2: 'y', spacing2: 20, count2: 2 },
  ]));
  strictOutput(rectSnap, plateVol + 4 * bossVol - holeVol, 1);

  // Circular pattern of earlier union boss after downstream hole
  const bossThenCenterHole = [
    { id: 'cylSk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 40 },
    { id: 'cyl', kind: 'extrude', sketch: 'cylSk', height: 10 },
    { id: 'bossSk', kind: 'sketch', profile: 'circle', center: [24, 0], radius: 4 },
    { id: 'boss', kind: 'extrude', sketch: 'bossSk', from: 10, height: 6 },
    { id: 'u1', kind: 'union', target: 'cyl', tool: 'boss' },
    { id: 'h1', kind: 'hole', target: 'u1', face: 'cyl.top', center: [0, 0], radius: 6, depth: 10 },
  ];
  const cylBaseVol = Math.PI * 40 * 40 * 10 - Math.PI * 6 * 6 * 10;
  const roundBossVol = Math.PI * 4 * 4 * 6;
  const circSnap = evaluateCadPart(docOf([
    ...bossThenCenterHole,
    { id: 'pat', kind: 'circular-feature-pattern', target: 'h1', source: 'u1', axis: 'z', count: 4, span: 360, full: true },
  ]));
  strictOutput(circSnap, cylBaseVol + 4 * roundBossVol, 1);

  // Profile-relief (emboss) admitted directly AND as earlier source after downstream hole
  const reliefBase = [
    { id: 'plateSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
    { id: 'plate', kind: 'extrude', sketch: 'plateSk', height: 10 },
    { id: 'relSk', kind: 'sketch', profile: 'rectangle', min: [8, 12], max: [16, 22] },
    { id: 'rel', kind: 'profile-relief', target: 'plate', faces: ['plate.top'], sketches: ['relSk'], depth: 3, mode: 'emboss' },
  ];
  const relDirect = evaluateCadPart(docOf([
    ...reliefBase,
    { id: 'pat', kind: 'linear-feature-pattern', target: 'rel', axis: 'x', spacing: 18, count: 3 },
  ]));
  strictOutput(relDirect, 80 * 40 * 10 + 3 * (8 * 10 * 3), 0);

  const relAfterHole = evaluateCadPart(docOf([
    ...reliefBase,
    { id: 'h1', kind: 'hole', target: 'rel', face: 'plate.top', center: [68, 20], radius: 3, depth: 10 },
    { id: 'pat', kind: 'linear-feature-pattern', target: 'h1', source: 'rel', axis: 'x', spacing: 18, count: 3 },
  ]));
  strictOutput(relAfterHole, 80 * 40 * 10 + 3 * (8 * 10 * 3) - Math.PI * 9 * 10, 1);
});

test('#5397: circular-feature-pattern of a hole (direct, explicit self-source, earlier source) and accurate circular error diagnostics', () => {
  const flangeBase = [
    { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 30 },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height: 12 },
    { id: 'n2', kind: 'hole', target: 'n1', center: [18, 0], radius: 3, axis: 'z', side: 'max' },
  ];
  const flangeVol = Math.PI * 30 * 30 * 12;
  const holeVol = Math.PI * 3 * 3 * 12;

  // 1. Direct target hole (no explicit source)
  const directSnap = evaluateCadPart(docOf([
    ...flangeBase,
    { id: 'n3', kind: 'circular-feature-pattern', target: 'n2', axis: 'z', count: 6, full: true },
  ]));
  strictOutput(directSnap, flangeVol - 6 * holeVol, 6);

  // 2. Explicit self-source pointing to the hole itself
  const selfSourceSnap = evaluateCadPart(docOf([
    ...flangeBase,
    { id: 'n3', kind: 'circular-feature-pattern', target: 'n2', source: 'n2', axis: 'z', count: 6, full: true },
  ]));
  strictOutput(selfSourceSnap, flangeVol - 6 * holeVol, 6);

  // 3. Earlier hole source after a downstream center hole
  const centerHoleVol = Math.PI * 6 * 6 * 12;
  const earlierHoleSnap = evaluateCadPart(docOf([
    ...flangeBase,
    { id: 'n2b', kind: 'hole', target: 'n2', center: [0, 0], radius: 6, axis: 'z', side: 'max' },
    { id: 'n3', kind: 'circular-feature-pattern', target: 'n2b', source: 'n2', axis: 'z', count: 6, full: true },
  ]));
  strictOutput(earlierHoleSnap, flangeVol - 6 * holeVol - centerHoleVol, 7);

  // 4. Invalid source (base extrude n1 instead of a patternable hole/cut/boss) reports circular context, never linear
  assert.throws(
    () => evaluateCadPart(docOf([
      ...flangeBase,
      { id: 'n3', kind: 'circular-feature-pattern', target: 'n2', source: 'n1', axis: 'z', count: 6, full: true },
    ])),
    err => err.code === 'REFERENCE'
      && /circular feature pattern source/i.test(err.message)
      && !/linear feature pattern/i.test(err.message),
  );
});

test('#6672: rectangular/linear/circular feature patterns succeed on disjoint, flush, and overlapping union result bodies while keeping difference-split refusal', () => {
  const plateVol = 60 * 40 * 12;
  const cylVol = Math.PI * 3 * 3 * 6;

  // 1. Disjoint multi-body union target (box Z∈[-6,6] + cylinder Z∈[7,13] -> union has 2 solid bodies)
  const disjointUnionSeed = [
    { id: 'aSk', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] },
    { id: 'a', kind: 'extrude', sketch: 'aSk', from: -6, height: 12 },
    { id: 'cSk', kind: 'sketch', profile: 'circle', center: [-14, -6], radius: 3 },
    { id: 'c1', kind: 'extrude', sketch: 'cSk', from: 7, height: 6 },
    { id: 'b1', kind: 'union', target: 'a', tool: 'c1' },
  ];
  const rectDisjoint = evaluateCadPart(docOf([
    ...disjointUnionSeed,
    { id: 'pat', kind: 'rectangular-feature-pattern', target: 'b1', axis: 'x', spacing: 12, count: 3, axis2: 'y', spacing2: 12, count2: 2 },
  ]));
  assert.equal(rectDisjoint.outputs.length, 1);
  assert.equal(checkBrep(rectDisjoint.outputs[0].brep, { strict: true }).valid, true);
  assert.ok(Math.abs(massPropertiesOf(rectDisjoint.outputs[0]).volume - (plateVol + 6 * cylVol)) < 1e-2);

  // 2. Linear & circular feature patterns on disjoint multi-body union target
  const linDisjoint = evaluateCadPart(docOf([
    ...disjointUnionSeed,
    { id: 'pat', kind: 'linear-feature-pattern', target: 'b1', axis: 'x', spacing: 12, count: 3 },
  ]));
  assert.equal(checkBrep(linDisjoint.outputs[0].brep, { strict: true }).valid, true);
  assert.ok(Math.abs(massPropertiesOf(linDisjoint.outputs[0]).volume - (plateVol + 3 * cylVol)) < 1e-2);

  const circDisjoint = evaluateCadPart(docOf([
    ...disjointUnionSeed,
    { id: 'pat', kind: 'circular-feature-pattern', target: 'b1', axis: 'z', count: 4, full: true },
  ]));
  assert.equal(checkBrep(circDisjoint.outputs[0].brep, { strict: true }).valid, true);
  assert.ok(Math.abs(massPropertiesOf(circDisjoint.outputs[0]).volume - (plateVol + 4 * cylVol)) < 1e-2);

  // 3. Flush (z=12) and overlapping (z=10) single-body union targets
  for (const fromZ of [10, 12]) {
    const flushSnap = evaluateCadPart(docOf([
      { id: 'aSk', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] },
      { id: 'a', kind: 'extrude', sketch: 'aSk', from: 0, height: 12 },
      { id: 'cSk', kind: 'sketch', profile: 'circle', center: [-14, -6], radius: 3 },
      { id: 'c1', kind: 'extrude', sketch: 'cSk', from: fromZ, height: 6 },
      { id: 'b1', kind: 'union', target: 'a', tool: 'c1' },
      { id: 'pat', kind: 'rectangular-feature-pattern', target: 'b1', axis: 'x', spacing: 12, count: 3, axis2: 'y', spacing2: 12, count2: 2 },
    ]));
    assert.equal(checkBrep(flushSnap.outputs[0].brep, { strict: true }).valid, true);
    const addedH = fromZ === 12 ? 6 : 4;
    const expectedVol = plateVol + 6 * (Math.PI * 3 * 3 * addedH);
    assert.ok(
      Math.abs(massPropertiesOf(flushSnap.outputs[0]).volume - expectedVol) < 0.05,
      `fromZ=${fromZ}: expected ${expectedVol}, got ${massPropertiesOf(flushSnap.outputs[0]).volume}`,
    );
  }

  // 4. Negative guard: difference split (2 bodies) STILL refuses with REFERENCE /one nonempty solid/
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'aSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'a', kind: 'extrude', sketch: 'aSk', height: 10 },
      { id: 'splitSk', kind: 'sketch', profile: 'rectangle', min: [28, -2], max: [32, 42] },
      { id: 'splitter', kind: 'extrude', sketch: 'splitSk', from: -2, height: 14 },
      { id: 'splitCut', kind: 'difference', target: 'a', tool: 'splitter' },
      { id: 'pat', kind: 'rectangular-feature-pattern', target: 'splitCut', axis: 'x', spacing: 12, count: 2, axis2: 'y', spacing2: 10, count2: 2 },
    ])),
    err => err.code === 'REFERENCE' && /one nonempty solid/i.test(err.message),
  );
});

