import test from 'node:test';
import assert from 'node:assert/strict';
import { CadPartError, brepMassProperties, checkBrep, checkOutput, emptyCadPart, evaluateCadPart, exportStep, importStep, loadCadPart, massPropertiesOf, outputOf, reevaluate, saveCadPart } from '@barocss/cad';
import { flatPatternDxf, flatPatternOf, registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

function evalDoc(features, parameters = {}) {
  return evaluateCadPart({ ...emptyCadPart(), parameters, features });
}

function assertStrictValid(snapshot, id) {
  const out = outputOf(snapshot, id);
  const report = checkOutput(out);
  assert.equal(report.valid, true, `${id} failed strict B-rep check: ${report.issues.join('; ')}`);
  assert.equal(out.bodyCount, 1, `${id} expected single solid body, got ${out.bodyCount}`);
  return out;
}

function measureOverlap(idA, idB, baseFeatures = [], parameters = {}) {
  const docFeatures = [
    ...baseFeatures,
    { id: 'overlapCheck', kind: 'intersect', target: idA, tool: idB },
  ];
  const snap = evaluateCadPart({ ...emptyCadPart(), parameters, features: docFeatures });
  const out = snap.outputs.find(o => o.id === 'overlapCheck');
  if (!out || out.bodyCount === 0 || out.brep.bodies.length === 0) return 0;
  return massPropertiesOf(out).volume;
}

test('tab-and-slot: orthogonal sheet-metal base + vertical plate with count, clearance, flatPatternOf, DXF, STEP, and zero interference', () => {
  const features = [
    {
      id: 'skBase',
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [100, 80],
    },
    {
      id: 'plateB',
      kind: 'sheet-base',
      sketch: 'skBase',
      thickness: 4,
      bendRadius: 2,
      kFactor: 0.4,
    },
    {
      id: 'skWall',
      kind: 'sketch',
      plane: { origin: [0, 20, 4], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [10, 0],
      max: [90, 35],
    },
    {
      id: 'plateA',
      kind: 'sheet-base',
      sketch: 'skWall',
      thickness: 3,
      bendRadius: 1.5,
      kFactor: 0.4,
    },
  ];
  const baseSnap = evalDoc(features);
  const brepA = outputOf(baseSnap, 'plateA').brep;
  // Find bottom straight edge of plateA facing z = 4 (edge endpoints at z ≈ 4, x=10..90).
  const bottomEdge = brepA.edges.find(e => {
    const p = e.curve.controlPoints;
    return p.length === 2 && Math.abs(p[0][2] - 4) < 1e-6 && Math.abs(p[1][2] - 4) < 1e-6 && Math.abs(Math.abs(p[1][0] - p[0][0]) - 80) < 1e-6;
  });
  assert.ok(bottomEdge, 'expected horizontal bottom edge on vertical plateA at z = 4');

  const topFaceB = outputOf(baseSnap, 'plateB').brep.faces.find(f => {
    const g = f.analytic;
    return g?.kind === 'plane' && Math.abs(g.normal[2] - 1) < 1e-6 && Math.abs(g.origin[2] - 4) < 1e-6;
  });
  assert.ok(topFaceB, 'expected top face on plateB at z = 4');

  const clearance = 0.15;
  const fullFeatures = [
    ...features,
    {
      id: 'ts1',
      kind: 'tab-and-slot',
      plateA: 'plateA',
      edge: bottomEdge.name ?? bottomEdge.id,
      plateB: 'plateB',
      face: topFaceB.name ?? topFaceB.id,
      length: 12,
      height: 4,
      count: 3,
      edgeOffset: 8,
      clearance,
      through: true,
    },
  ];
  const snap = evalDoc(fullFeatures);
  const outA = assertStrictValid(snap, 'ts1/0');
  const outB = assertStrictValid(snap, 'ts1/1');

  // Volume accounting: 3 tabs of 12 * 3 * 4 = 432 mm³ added to plateA; 3 slots of 12.3 * 3.3 * 4 removed from plateB.
  const volA0 = massPropertiesOf(outputOf(baseSnap, 'plateA')).volume;
  const volB0 = massPropertiesOf(outputOf(baseSnap, 'plateB')).volume;
  const volA1 = massPropertiesOf(outA).volume;
  const volB1 = massPropertiesOf(outB).volume;
  assert.ok(Math.abs((volA1 - volA0) - 3 * 12 * 3 * 4) < 1e-4, `expected tab volume +432, got ${volA1 - volA0}`);
  const expectedSlotVol = 3 * (12 + 2 * clearance) * (3 + 2 * clearance) * 4;
  assert.ok(Math.abs((volB0 - volB1) - expectedSlotVol) < 1e-4, `expected slot volume -${expectedSlotVol}, got ${volB0 - volB1}`);

  // Exact clearance check: expanding clearance overlap test confirms zero solid interference.
  const overlap = measureOverlap('ts1/0', 'ts1/1', fullFeatures);
  assert.equal(overlap, 0, 'tab and slot must have zero volumetric interference');

  // Sheet metal flat pattern & DXF work seamlessly with slots and tabs!
  const flatB = flatPatternOf(outB);
  assert.equal(flatB.loops.length, 4, 'slotted sheet plateB must have 1 outer loop + 3 through-slot hole loops');
  const dxfB = flatPatternDxf(flatB, { profile: 'default' });
  assert.ok(dxfB.entities.length >= 16, 'flatPatternDxf must serialize outer loop + slot loops');

  const flatA = flatPatternOf(outA);
  assert.ok(flatA.area > (80 * 35), 'flatPattern area of plateA must include extruded tabs');

  // STEP export works for both outputs
  const stepA = exportStep(outA.brep, { schema: 'AP242', modelName: 'plateA' });
  const stepB = exportStep(outB.brep, { schema: 'AP242', modelName: 'plateB' });
  assert.ok(stepA.includes('END-ISO-10303-21;') && stepB.includes('END-ISO-10303-21;'));

  // saveCadPart / loadCadPart roundtrip
  const reloaded = loadCadPart(saveCadPart(snap));
  assertStrictValid(reloaded, 'ts1/0');
  assertStrictValid(reloaded, 'ts1/1');
});

test('tab-and-slot: blind slot mode, pitch mode, zero-clearance interference=0, and angled (60°) plates', () => {
  // Thick base plate (T = 10mm) with blind slots (slotDepth = 6, height = 5)
  const blindFeatures = [
    { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
    { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 10 },
    { id: 'skA', kind: 'sketch', plane: { origin: [0, 28, 10], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [10, 0], max: [90, 30] },
    { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 4 },
  ];
  const baseSnap = evalDoc(blindFeatures);
  const edgeA = outputOf(baseSnap, 'plateA').brep.edges.find(e => {
    const p = e.curve.controlPoints;
    return Math.abs(p[0][2] - 10) < 1e-6 && Math.abs(p[1][2] - 10) < 1e-6 && Math.abs(Math.abs(p[1][0] - p[0][0]) - 80) < 1e-6;
  });
  const topFaceB = outputOf(baseSnap, 'plateB').brep.faces.find(f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.normal[2] - 1) < 1e-6 && Math.abs(f.analytic.origin[2] - 10) < 1e-6);

  const features = [
    ...blindFeatures,
    {
      id: 'tsBlind',
      kind: 'tab-and-slot',
      plateA: 'plateA',
      edge: edgeA.name ?? edgeA.id,
      plateB: 'plateB',
      face: topFaceB.name ?? topFaceB.id,
      length: 10,
      height: 5,
      pitch: 25,
      edgeOffset: 5,
      clearance: 0.2,
      through: false,
      slotDepth: 6,
    },
  ];
  const snap = evalDoc(features);
  assertStrictValid(snap, 'tsBlind/0');
  const outB = assertStrictValid(snap, 'tsBlind/1');

  // Verify blind slot depth: usable span = 80 - 10 = 70 -> count = 1 + floor(60/25) = 3 tabs!
  const volB0 = massPropertiesOf(outputOf(baseSnap, 'plateB')).volume;
  const volB1 = massPropertiesOf(outB).volume;
  const expectedCut = 3 * 10.4 * 4.4 * 6;
  assert.ok(Math.abs((volB0 - volB1) - expectedCut) < 1e-3, `blind pocket volume delta expected ${expectedCut}, got ${volB0 - volB1}`);
  assert.equal(measureOverlap('tsBlind/0', 'tsBlind/1', features), 0);

  // Refusal checks for blind slot violations
  assert.throws(() => evalDoc([
    ...blindFeatures,
    {
      id: 'tsBadDepth', kind: 'tab-and-slot', plateA: 'plateA', edge: edgeA.name ?? edgeA.id, plateB: 'plateB', face: topFaceB.name ?? topFaceB.id,
      length: 10, height: 8, count: 2, edgeOffset: 5, clearance: 0.1, through: false, slotDepth: 6,
    },
  ]), err => err instanceof CadPartError && /TAB_EXCEEDS_SLOT/.test(err.message));

  assert.throws(() => evalDoc([
    ...blindFeatures,
    {
      id: 'tsTooDeep', kind: 'tab-and-slot', plateA: 'plateA', edge: edgeA.name ?? edgeA.id, plateB: 'plateB', face: topFaceB.name ?? topFaceB.id,
      length: 10, height: 5, count: 2, edgeOffset: 5, clearance: 0.1, through: false, slotDepth: 10,
    },
  ]), err => err instanceof CadPartError && /SLOT_TOO_DEEP/.test(err.message));

  // Zero-clearance exact fit has 0 volumetric interference
  const zeroClearFeatures = [
    ...blindFeatures,
    {
      id: 'tsZero', kind: 'tab-and-slot', plateA: 'plateA', edge: edgeA.name ?? edgeA.id, plateB: 'plateB', face: topFaceB.name ?? topFaceB.id,
      length: 12, height: 4, count: 3, edgeOffset: 6, clearance: 0, through: true,
    },
  ];
  const zeroSnap = evalDoc(zeroClearFeatures);
  assertStrictValid(zeroSnap, 'tsZero/0');
  assertStrictValid(zeroSnap, 'tsZero/1');
  assert.equal(measureOverlap('tsZero/0', 'tsZero/1', zeroClearFeatures), 0);

  // Angled (60°) plateA landing flush along plateB's top face
  const rad60 = Math.PI / 3;
  const n60 = [0, -Math.sin(rad60), Math.cos(rad60)];
  const x60 = [1, 0, 0];
  const angledBase = [
    { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
    { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 4 },
    { id: 'skA', kind: 'sketch', plane: { origin: [0, 30, 4], normal: n60, xAxis: x60 }, profile: 'rectangle', min: [10, 0], max: [90, 30] },
    { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 3 },
  ];
  const angBaseSnap = evalDoc(angledBase);
  const edgeAng = outputOf(angBaseSnap, 'plateA').brep.edges.find(e => {
    const p = e.curve.controlPoints;
    return p.length === 2 && Math.abs(p[0][2] - 4) < 1e-5 && Math.abs(p[1][2] - 4) < 1e-5 && Math.abs(Math.abs(p[1][0] - p[0][0]) - 80) < 1e-5;
  });
  const topFaceAng = outputOf(angBaseSnap, 'plateB').brep.faces.find(f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.normal[2] - 1) < 1e-6 && Math.abs(f.analytic.origin[2] - 4) < 1e-6);
  const angFeatures = [
    ...angledBase,
    {
      id: 'tsAng', kind: 'tab-and-slot', plateA: 'plateA', edge: edgeAng.name ?? edgeAng.id, plateB: 'plateB', face: topFaceAng.name ?? topFaceAng.id,
      length: 12, height: 3, count: 3, edgeOffset: 8, clearance: 0.1, through: true,
    },
  ];
  const angSnap = evalDoc(angFeatures);
  assertStrictValid(angSnap, 'tsAng/0');
  assertStrictValid(angSnap, 'tsAng/1');
  assert.equal(measureOverlap('tsAng/0', 'tsAng/1', angFeatures), 0);
});

test('#1281: tab-and-slot refuses clearance-expanded slot touches/overlaps while retaining positive-web openings', () => {
  const baseFeatures = [
    { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
    { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 2 },
    {
      id: 'skA',
      kind: 'sketch',
      plane: { origin: [0, 28, 2], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [10, 0],
      max: [90, 30],
    },
    { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 2 },
  ];
  const baseSnap = evalDoc(baseFeatures);
  const baseDocBefore = JSON.stringify(baseSnap.document);

  const makeFeatures = (length, extra = {}) => [
    ...baseFeatures,
    {
      id: 'ts',
      kind: 'tab-and-slot',
      plateA: 'plateA',
      edge: 'plateA.bottom|plateA.side0',
      plateB: 'plateB',
      face: 'plateB.top',
      length,
      height: 2,
      count: 3,
      pitch: 9.1,
      edgeOffset: 5,
      clearance: 0.1,
      through: true,
      ...extra,
    },
  ];

  // Positive-web controls: 8.00 mm (+0.90 mm web) and 8.89 mm (+0.01 mm web) retain 3 independent openings (genus 3)
  for (const length of [8.00, 8.89]) {
    const features = makeFeatures(length);
    const snap = evalDoc(features);
    assertStrictValid(snap, 'ts/0');
    assertStrictValid(snap, 'ts/1');

    const reloaded = loadCadPart(saveCadPart(snap));
    const outA = assertStrictValid(reloaded, 'ts/0');
    const outB = assertStrictValid(reloaded, 'ts/1');
    const repB = checkOutput(outB);
    assert.equal(repB.topology.length, 1);
    assert.equal(repB.topology[0].genus, 3, `length ${length} must keep 3 independent through openings (genus 3)`);

    const topFaceB = outB.brep.faces.find(f => f.name?.startsWith('plateB.top'));
    assert.ok(topFaceB, 'expected plateB.top face on receiver');
    const topLoops = outB.brep.loops.filter(l => l.face === topFaceB.id);
    assert.equal(topLoops.length, 4, `length ${length} plateB.top must have 1 outer + 3 slot loops`);

    const expectedVolB = 100 * 60 * 2 - 3 * (length + 0.2) * 2.2 * 2;
    const expectedVolA = 80 * 30 * 2 + 3 * length * 2 * 2;
    assert.ok(Math.abs(massPropertiesOf(outB).volume - expectedVolB) < 1e-4);
    assert.ok(Math.abs(massPropertiesOf(outA).volume - expectedVolA) < 1e-4);
    assert.equal(measureOverlap('ts/0', 'ts/1', features), 0);
  }

  // Zero-web (8.90 mm -> 0 mm) and negative-web (9.00 mm -> -0.10 mm) must refuse before mutating either solid
  for (const [length, expectedWeb] of [[8.90, '0'], [9.00, '-0.1']]) {
    const badDoc = { ...emptyCadPart(), features: makeFeatures(length) };
    assert.throws(
      () => reevaluate(baseSnap, { document: badDoc }),
      err =>
        err instanceof CadPartError &&
        err.code === 'SLOTS_OVERLAP' &&
        err.details.category === 'PARAMETER' &&
        err.message.includes('pitch 9.1 mm') &&
        err.message.includes('clearance 0.1 mm') &&
        err.message.includes(`remaining web ${expectedWeb} mm`),
    );
    assert.equal(JSON.stringify(baseSnap.document), baseDocBefore);
    assert.equal(baseSnap.outputs.length, 2);
    assertStrictValid(baseSnap, 'plateA');
    assertStrictValid(baseSnap, 'plateB');
  }

  // Bare-tab touching (9.10 mm) continues to refuse with TABS_OVERLAP
  assert.throws(
    () => evalDoc(makeFeatures(9.10)),
    err => err instanceof CadPartError && err.code === 'TABS_OVERLAP' && err.details.category === 'PARAMETER',
  );

  // Count-only and pitch-only spacing modes also refuse clearance-expanded slot overlap
  assert.throws(
    () => evalDoc(makeFeatures(26.5, { count: 3, pitch: undefined, edgeOffset: 0, clearance: 0.2 })),
    err =>
      err instanceof CadPartError &&
      err.code === 'SLOTS_OVERLAP' &&
      err.message.includes('pitch 26.75 mm') &&
      err.message.includes('clearance 0.2 mm') &&
      err.message.includes('remaining web -0.15 mm'),
  );
  assert.throws(
    () => evalDoc(makeFeatures(8.90, { count: undefined, pitch: 9.1, clearance: 0.1 })),
    err => err instanceof CadPartError && err.code === 'SLOTS_OVERLAP',
  );
  assert.throws(
    () => evalDoc(makeFeatures(4, { count: undefined, pitch: undefined, clearance: 2 })),
    err =>
      err instanceof CadPartError &&
      err.code === 'SLOTS_OVERLAP' &&
      err.message.includes('pitch 8 mm') &&
      err.message.includes('clearance 2 mm') &&
      err.message.includes('remaining web 0 mm'),
  );
});

test('#1324: tab-and-slot refuses receiver outer/inner boundary touches and crossings while preserving positive-rim openings', () => {
  const assertReceiverTopologies = (snap, expectedGenus, expectedReceiverVol, expectedTopLoops, label) => {
    const outA = assertStrictValid(snap, 'ts/0');
    const outB = assertStrictValid(snap, 'ts/1');

    const reloaded = loadCadPart(saveCadPart(snap));
    assertStrictValid(reloaded, 'ts/0');
    const relB = assertStrictValid(reloaded, 'ts/1');
    const repB = checkOutput(relB);
    assert.equal(repB.topology.length, 1, `${label}: expected single body topology`);
    assert.equal(repB.topology[0].genus, expectedGenus, `${label}: native save/load genus mismatch`);
    const volRelB = massPropertiesOf(relB).volume;
    assert.ok(
      Math.abs(volRelB - expectedReceiverVol) < 1e-2,
      `${label}: native volume expected ${expectedReceiverVol}, got ${volRelB}`,
    );
    const topFaceRel = relB.brep.faces.find(f => f.name?.includes('.top'));
    assert.ok(topFaceRel, `${label}: missing top face after native reload`);
    assert.equal(
      relB.brep.loops.filter(l => l.face === topFaceRel.id).length,
      expectedTopLoops,
      `${label}: top face loop count mismatch after native reload`,
    );

    const stepBrep = importStep(exportStep(outB.brep, { schema: 'AP242', modelName: 'receiver' }));
    const stepRep = checkBrep(stepBrep, { strict: true });
    assert.equal(stepRep.valid, true, `${label}: STEP reimport strict B-rep failed: ${stepRep.issues.join('; ')}`);
    assert.equal(stepRep.topology[0].genus, expectedGenus, `${label}: STEP reimport genus mismatch`);
    const stepVol = brepMassProperties(stepBrep, 1).volume;
    assert.ok(
      Math.abs(stepVol - expectedReceiverVol) < 1e-2,
      `${label}: STEP volume expected ${expectedReceiverVol}, got ${stepVol}`,
    );
    const stepTop = stepBrep.faces.find(f => f.name?.includes('.top'));
    assert.ok(stepTop, `${label}: missing top face after STEP reimport`);
    assert.equal(
      stepBrep.loops.filter(l => l.face === stepTop.id).length,
      expectedTopLoops,
      `${label}: top face loop count mismatch after STEP reimport`,
    );
    return { outA, outB };
  };

  const makeIssueBase = Y => [
    { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
    { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 2 },
    {
      id: 'skA',
      kind: 'sketch',
      plane: { origin: [0, Y, 2], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [10, 0],
      max: [90, 30],
    },
    { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 2 },
  ];
  const makeIssueFeatures = (Y, extra = {}) => [
    ...makeIssueBase(Y),
    {
      id: 'ts',
      kind: 'tab-and-slot',
      plateA: 'plateA',
      edge: 'plateA.bottom|plateA.side0',
      plateB: 'plateB',
      face: 'plateB.top',
      length: 8,
      height: 2,
      count: 3,
      pitch: 9.1,
      edgeOffset: 5,
      clearance: 0.1,
      through: true,
      ...extra,
    },
  ];

  // 1. Exact #1324 table: Y=59.89 (0.01 mm inside) passes native & STEP with genus 3 and volume 11891.76 mm³
  const expectedIssueVol = 100 * 60 * 2 - 3 * (8 + 0.2) * (2 + 0.2) * 2; // 11891.76 mm³
  const pass5989 = evalDoc(makeIssueFeatures(59.89));
  assertReceiverTopologies(pass5989, 3, expectedIssueVol, 4, 'issue Y=59.89');
  assert.equal(measureOverlap('ts/0', 'ts/1', makeIssueFeatures(59.89)), 0);

  // Opposite boundary positive rim: Y=2.11 (0.01 mm inside Y=0) also passes cleanly
  const pass211 = evalDoc(makeIssueFeatures(2.11));
  assertReceiverTopologies(pass211, 3, expectedIssueVol, 4, 'opposite Y=2.11');

  // 2. Exact #1324 rejection cases: Y=59.90 (touches), Y=59.95 (crosses by 0.05 mm), Y=61.10 (center outside),
  //    plus opposite edge Y=2.10 / 2.05 and blind mode Y=59.90 — refuse before mutating either solid!
  for (const [Y, extra] of [
    [59.90, {}],
    [59.95, {}],
    [61.10, {}],
    [2.10, {}],
    [2.05, {}],
    [59.90, { through: false, slotDepth: 1.5 }],
  ]) {
    const baseSnap = evalDoc(makeIssueBase(Y));
    const baseDocBefore = JSON.stringify(baseSnap.document);
    const badDoc = { ...emptyCadPart(), features: makeIssueFeatures(Y, extra) };
    assert.throws(
      () => reevaluate(baseSnap, { document: badDoc }),
      err =>
        err instanceof CadPartError &&
        err.code === 'SLOT_OUTSIDE_FACE' &&
        err.details.category === 'GEOMETRY' &&
        err.message.includes('slot 1') &&
        err.message.includes('outer boundary'),
      `expected SLOT_OUTSIDE_FACE refusal at Y=${Y} (${JSON.stringify(extra)})`,
    );
    assert.equal(JSON.stringify(baseSnap.document), baseDocBefore);
    assert.equal(baseSnap.outputs.length, 2);
    assertStrictValid(baseSnap, 'plateA');
    assertStrictValid(baseSnap, 'plateB');
  }

  // Last slot crossing X=100 while slots 1 & 2 stay inside reports slot 3
  assert.throws(
    () => evalDoc([
      { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
      { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 2 },
      { id: 'skA', kind: 'sketch', plane: { origin: [0, 30, 2], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [10, 0], max: [105, 30] },
      { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 2 },
      { id: 'ts', kind: 'tab-and-slot', plateA: 'plateA', edge: 'plateA.bottom|plateA.side0', plateB: 'plateB', face: 'plateB.top', length: 8, height: 2, count: 3, edgeOffset: 4, clearance: 0.1, through: true },
    ]),
    err => err instanceof CadPartError && err.code === 'SLOT_OUTSIDE_FACE' && err.message.includes('slot 3') && err.message.includes('outer boundary'),
  );

  // 3. Concave outer boundary (U-notch floor at y=45 over x=[35..65]): slot 2 faces notch while slots 1 & 3 sit below y=60
  const concaveBase = Y => [
    { id: 'skB', kind: 'sketch', profile: 'polygon', points: [[0, 0], [100, 0], [100, 60], [65, 60], [65, 45], [35, 45], [35, 60], [0, 60]] },
    { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 2 },
    { id: 'skA', kind: 'sketch', plane: { origin: [0, Y, 2], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [10, 0], max: [90, 30] },
    { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 2 },
  ];
  const makeConcaveFeatures = Y => [
    ...concaveBase(Y),
    { id: 'ts', kind: 'tab-and-slot', plateA: 'plateA', edge: 'plateA.bottom|plateA.side0', plateB: 'plateB', face: 'plateB.top', length: 10, height: 2, count: 3, edgeOffset: 5, clearance: 0.1, through: true },
  ];
  const concaveVol = (100 * 60 - 30 * 15) * 2 - 3 * 10.2 * 2.2 * 2;
  assertReceiverTopologies(evalDoc(makeConcaveFeatures(44.89)), 3, concaveVol, 4, 'concave Y=44.89');
  for (const Y of [44.90, 44.95]) {
    assert.throws(
      () => evalDoc(makeConcaveFeatures(Y)),
      err => err instanceof CadPartError && err.code === 'SLOT_OUTSIDE_FACE' && err.message.includes('slot 2') && err.message.includes('outer boundary'),
      `concave notch Y=${Y} must refuse slot 2`,
    );
  }

  // 4. Inner circular hole boundary: tangency, crossing, enclosed tiny hole, and slot-inside-hole vs positive rim
  const holedFeatures = (Y, center, radius, count = 3) => [
    { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
    { id: 'baseB', kind: 'extrude', sketch: 'skB', height: 2 },
    { id: 'plateB', kind: 'hole', target: 'baseB', center, radius },
    { id: 'skA', kind: 'sketch', plane: { origin: [0, Y, 2], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [10, 0], max: [90, 30] },
    { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 2 },
    { id: 'ts', kind: 'tab-and-slot', plateA: 'plateA', edge: 'plateA.bottom|plateA.side0', plateB: 'plateB', face: 'baseB.top', length: 10, height: 2, count, edgeOffset: 5, clearance: 0.1, through: true },
  ];
  const holedVol = (100 * 60 - Math.PI * 25) * 2 - 3 * 10.2 * 2.2 * 2;
  assertReceiverTopologies(evalDoc(holedFeatures(46.89, [50, 52], 5)), 4, holedVol, 5, 'inner hole Y=46.89');
  for (const Y of [46.90, 46.95]) {
    assert.throws(
      () => evalDoc(holedFeatures(Y, [50, 52], 5)),
      err => err instanceof CadPartError && err.code === 'SLOT_OUTSIDE_FACE' && err.message.includes('slot 2') && err.message.includes('inner boundary'),
      `inner hole Y=${Y} must refuse slot 2`,
    );
  }
  assert.throws(
    () => evalDoc(holedFeatures(41, [50, 40], 0.4)),
    err => err instanceof CadPartError && err.code === 'SLOT_OUTSIDE_FACE' && err.message.includes('slot 2') && err.message.includes('inner boundary'),
    'tiny inner hole enclosed inside slot 2 must be refused',
  );
  assert.throws(
    () => evalDoc(holedFeatures(41, [50, 40], 15, 1)),
    err => err instanceof CadPartError && err.code === 'SLOT_OUTSIDE_FACE' && err.message.includes('slot 1') && err.message.includes('inner boundary'),
    'slot completely inside inner hole must be refused',
  );

  // 5. Curved outer arc boundary (circle radius 30 at [50,30]): positive rim vs tangency/crossing
  const circFeatures = Y => [
    { id: 'skB', kind: 'sketch', profile: 'circle', center: [50, 30], radius: 30 },
    { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 2 },
    { id: 'skA', kind: 'sketch', plane: { origin: [0, Y, 2], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [10, 0], max: [90, 30] },
    { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 2 },
    { id: 'ts', kind: 'tab-and-slot', plateA: 'plateA', edge: 'plateA.bottom|plateA.side0', plateB: 'plateB', face: 'plateB.top', length: 10, height: 2, count: 1, edgeOffset: 5, clearance: 0.1, through: true },
  ];
  const circVol = Math.PI * 900 * 2 - 10.2 * 2.2 * 2;
  assertReceiverTopologies(evalDoc(circFeatures(59.45)), 1, circVol, 2, 'circular outer rim Y=59.45');
  for (const Y of [30 + Math.sqrt(900 - 5.1 * 5.1) - 0.1, 59.47]) {
    assert.throws(
      () => evalDoc(circFeatures(Y)),
      err => err instanceof CadPartError && err.code === 'SLOT_OUTSIDE_FACE' && err.message.includes('slot 1') && err.message.includes('outer boundary'),
      `circular outer boundary Y=${Y} must refuse`,
    );
  }

  // 6. Angled (60°) plateA near receiver outer boundary: positive rim vs touching/crossing
  const rad60 = Math.PI / 3;
  const n60 = [0, -Math.sin(rad60), Math.cos(rad60)];
  const x60 = [1, 0, 0];
  const makeAngledFeatures = Y => {
    const base = [
      { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
      { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 4 },
      { id: 'skA', kind: 'sketch', plane: { origin: [0, Y, 4], normal: n60, xAxis: x60 }, profile: 'rectangle', min: [10, 0], max: [90, 30] },
      { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 3 },
    ];
    const edgeAng = outputOf(evalDoc(base), 'plateA').brep.edges.find(e => {
      const p = e.curve.controlPoints;
      return p.length === 2 && Math.abs(p[0][2] - 4) < 1e-5 && Math.abs(p[1][2] - 4) < 1e-5 && Math.abs(Math.abs(p[1][0] - p[0][0]) - 80) < 1e-5;
    });
    assert.ok(edgeAng);
    return [
      ...base,
      { id: 'ts', kind: 'tab-and-slot', plateA: 'plateA', edge: edgeAng.name ?? edgeAng.id, plateB: 'plateB', face: 'plateB.top', length: 12, height: 3, count: 3, edgeOffset: 8, clearance: 0.1, through: true },
    ];
  };
  const angledSnap = evalDoc(makeAngledFeatures(59.89));
  assertStrictValid(angledSnap, 'ts/0');
  const angledB = assertStrictValid(angledSnap, 'ts/1');
  assert.equal(checkOutput(angledB).topology[0].genus, 3);
  const angledStep = importStep(exportStep(angledB.brep, { schema: 'AP242', modelName: 'angledB' }));
  const angledStepRep = checkBrep(angledStep, { strict: true });
  assert.equal(angledStepRep.valid, true);
  assert.equal(angledStepRep.topology[0].genus, 3);
  assert.equal(measureOverlap('ts/0', 'ts/1', makeAngledFeatures(59.89)), 0);
  for (const Y of [59.90, 59.95]) {
    assert.throws(
      () => evalDoc(makeAngledFeatures(Y)),
      err => err instanceof CadPartError && err.code === 'SLOT_OUTSIDE_FACE' && err.message.includes('slot 1') && err.message.includes('outer boundary'),
      `angled 60° Y=${Y} must refuse`,
    );
  }
});

test('finger-joint: orthogonal corner & angled (60°) interlocking joints with clearance and bypass', () => {
  // Orthogonal corner joint along Y (0..80): Plate A in XY (x:0..60, y:0..80, z:0..4), Plate B in YZ (x:0..4, y:0..80, z:0..50)
  const orthoBase = [
    { id: 'skA', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 80] },
    { id: 'plateA', kind: 'sheet-base', sketch: 'skA', thickness: 4, bendRadius: 2, kFactor: 0.4 },
    { id: 'skB', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }, profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'plateB', kind: 'sheet-base', sketch: 'skB', thickness: 4, bendRadius: 2, kFactor: 0.4 },
  ];
  const features = [
    ...orthoBase,
    {
      id: 'fj1',
      kind: 'finger-joint',
      plateA: 'plateA',
      plateB: 'plateB',
      fingerCount: 5,
      clearance: 0.2,
      startWithTab: true,
    },
  ];
  const snap = evalDoc(features);
  const outA = assertStrictValid(snap, 'fj1/0');
  const outB = assertStrictValid(snap, 'fj1/1');
  assert.equal(measureOverlap('fj1/0', 'fj1/1', features), 0, 'finger-joint plates must have zero interference');

  // Verify flat pattern still unfolds both finger-jointed sheet plates cleanly!
  const flatA = flatPatternOf(outA);
  const flatB = flatPatternOf(outB);
  assert.ok(flatA.area > 0 && flatB.area > 0);
  const stepA = exportStep(outA.brep, { schema: 'AP242', modelName: 'fjPlateA' });
  assert.ok(stepA.includes('END-ISO-10303-21;'));

  // Verify bypass preserves original solids
  const overlapBypass = measureOverlap('fjBypass/0', 'fjBypass/1', [
    ...orthoBase,
    { id: 'fjBypass', kind: 'finger-joint', plateA: 'plateA', plateB: 'plateB', fingerCount: 5, clearance: 0.2, bypass: true },
  ]);
  assert.ok(overlapBypass > 1000, 'bypassed finger joint must retain original overlapping corner volume');

  // Angled crossing plates (60° dihedral) using fingerWidth mode
  const rad60 = Math.PI / 3;
  const n60 = [Math.sin(rad60), 0, Math.cos(rad60)];
  const x60 = [0, 1, 0];
  const angledFeatures = [
    { id: 'skA', kind: 'sketch', profile: 'rectangle', min: [-10, 0], max: [50, 60] },
    { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 4 },
    { id: 'skB', kind: 'sketch', plane: { origin: [0, 0, 0], normal: n60, xAxis: x60 }, profile: 'rectangle', min: [0, -10], max: [60, 40] },
    { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 4 },
    { id: 'fj60', kind: 'finger-joint', plateA: 'plateA', plateB: 'plateB', fingerWidth: 12, clearance: 0.1, startWithTab: false },
  ];
  const snap60 = evalDoc(angledFeatures);
  assertStrictValid(snap60, 'fj60/0');
  assertStrictValid(snap60, 'fj60/1');
  assert.equal(measureOverlap('fj60/0', 'fj60/1', angledFeatures), 0, 'angled 60° finger-joint must have zero interference');

  // Refusals: parallel plates & disjoint plates
  assert.throws(() => evalDoc([
    { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'p1', kind: 'extrude', sketch: 'sk1', height: 4 },
    { id: 'sk2', kind: 'sketch', plane: { origin: [0, 0, 2], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'p2', kind: 'extrude', sketch: 'sk2', height: 4 },
    { id: 'badPar', kind: 'finger-joint', plateA: 'p1', plateB: 'p2', fingerCount: 4, clearance: 0 },
  ]), err => err instanceof CadPartError && /PLATES_PARALLEL/.test(err.message));
});

test('dogbone: classic-dogbone, t-bone (default & flip), minimal on blind pocket & through-slot, zero interference with square mating insert', () => {
  // Base plate 100x80x10 with blind rectangular pocket [20..60, 20..50, z:4..10]
  const makePlateWithPocket = (through) => [
    { id: 'skOuter', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 80] },
    { id: 'plate', kind: 'extrude', sketch: 'skOuter', height: 10 },
    {
      id: 'skPocket',
      kind: 'sketch',
      plane: { origin: [0, 0, through ? -1 : 4], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [20, 20],
      max: [60, 50],
    },
    { id: 'pocketTool', kind: 'extrude', sketch: 'skPocket', height: through ? 12 : 8 },
    { id: 'slottedPlate', kind: 'difference', target: 'plate', tool: 'pocketTool' },
  ];

  // Test all 3 styles on both blind pocket (selecting floor face!) and through-slot (selecting wall faces!)
  for (const style of ['classic-dogbone', 't-bone', 'minimal']) {
    for (const through of [false, true]) {
      const prep = makePlateWithPocket(through);
      const prepSnap = evalDoc(prep);
      const brepPre = outputOf(prepSnap, 'slottedPlate').brep;
      // Pick pocket floor (blind) or pocket side walls (through)
      const faceNames = through
        ? brepPre.faces.filter(f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.normal[2]) < 1e-3 && (
            Math.abs(f.analytic.origin[0] - 20) < 1e-4 || Math.abs(f.analytic.origin[0] - 60) < 1e-4 ||
            Math.abs(f.analytic.origin[1] - 20) < 1e-4 || Math.abs(f.analytic.origin[1] - 50) < 1e-4
          )).map(f => f.name ?? f.id)
        : [brepPre.faces.find(f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.normal[2] - 1) < 1e-4 && Math.abs(f.analytic.origin[2] - 4) < 1e-4)].filter(Boolean).map(f => f.name ?? f.id);
      assert.ok(faceNames.length > 0, `expected pocket selection faces for through=${through}`);

      const features = [
        ...prep,
        {
          id: 'db',
          kind: 'dogbone',
          target: 'slottedPlate',
          faces: faceNames,
          bitDiameter: 6,
          style,
        },
        // Square insert exactly matching pocket nominal walls [20..60, 20..50, z:4..15]
        {
          id: 'skInsert',
          kind: 'sketch',
          plane: { origin: [0, 0, through ? 0 : 4], normal: [0, 0, 1], xAxis: [1, 0, 0] },
          profile: 'rectangle',
          min: [20, 20],
          max: [60, 50],
        },
        { id: 'insertPart', kind: 'extrude', sketch: 'skInsert', height: 12 },
      ];
      const snap = evalDoc(features);
      const outDb = assertStrictValid(snap, 'db');
      assert.ok(massPropertiesOf(outDb).volume < massPropertiesOf(outputOf(prepSnap, 'slottedPlate')).volume, `${style} must remove material`);
      // Square mating part seats inside dogbone pocket with 0 interference!
      assert.equal(measureOverlap('db', 'insertPart', features), 0, `${style} (through=${through}) must clear square mating insert with 0 interference`);

      if (style === 't-bone') {
        const snapFlip = evalDoc([
          ...prep,
          { id: 'dbFlip', kind: 'dogbone', target: 'slottedPlate', faces: faceNames, bitDiameter: 6, style: 't-bone', flip: true },
        ]);
        assertStrictValid(snapFlip, 'dbFlip');
      }
    }
  }

  // Test volume ordering: minimal < t-bone (or compare volume removed vs classic-dogbone) & explicit rotated vertical plate edge selection
  const blindPrep = makePlateWithPocket(false);
  const blindSnap = evalDoc(blindPrep);
  const floorFace = outputOf(blindSnap, 'slottedPlate').brep.faces.find(f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.normal[2] - 1) < 1e-4 && Math.abs(f.analytic.origin[2] - 4) < 1e-4);
  const baseVol = massPropertiesOf(outputOf(blindSnap, 'slottedPlate')).volume;
  const volMinRemoved = baseVol - massPropertiesOf(outputOf(evalDoc([...blindPrep, { id: 'd', kind: 'dogbone', target: 'slottedPlate', faces: [floorFace.name ?? floorFace.id], bitDiameter: 6, style: 'minimal' }]), 'd')).volume;
  const volClassicRemoved = baseVol - massPropertiesOf(outputOf(evalDoc([...blindPrep, { id: 'd', kind: 'dogbone', target: 'slottedPlate', faces: [floorFace.name ?? floorFace.id], bitDiameter: 6, style: 'classic-dogbone' }]), 'd')).volume;
  assert.ok(volMinRemoved < volClassicRemoved, `minimal (${volMinRemoved.toFixed(2)} mm³) must remove less material than classic-dogbone (${volClassicRemoved.toFixed(2)} mm³)`);

  // Through-slotted sheet plate with dogbone reliefs still produces valid flatPatternOf + DXF!
  const sheetSlotFeatures = [
    { id: 'skS', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
    { id: 'sheet', kind: 'sheet-base', sketch: 'skS', thickness: 3, bendRadius: 1.5, kFactor: 0.4 },
    { id: 'skSlot', kind: 'sketch', plane: { origin: [0, 0, -1], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [25, 22], max: [55, 38] },
    { id: 'cutter', kind: 'extrude', sketch: 'skSlot', height: 5 },
    { id: 'slotted', kind: 'difference', target: 'sheet', tool: 'cutter' },
  ];
  const sheetPre = evalDoc(sheetSlotFeatures);
  const verticalCornerEdges = outputOf(sheetPre, 'slotted').brep.edges.filter(e => {
    const p = e.curve.controlPoints;
    return p.length === 2 && (Math.abs(p[0][0] - 25) < 1e-4 || Math.abs(p[0][0] - 55) < 1e-4) && (Math.abs(p[0][1] - 22) < 1e-4 || Math.abs(p[0][1] - 38) < 1e-4) && Math.abs(p[0][2] - p[1][2]) > 1;
  }).map(e => e.name ?? e.id);
  assert.equal(verticalCornerEdges.length, 4);
  const sheetDbSnap = evalDoc([
    ...sheetSlotFeatures,
    { id: 'sheetDb', kind: 'dogbone', target: 'slotted', edges: verticalCornerEdges, bitDiameter: 4, style: 'classic-dogbone' },
  ]);
  const outSheetDb = assertStrictValid(sheetDbSnap, 'sheetDb');
  const flatDb = flatPatternOf(outSheetDb);
  assert.ok(flatPatternDxf(flatDb, { profile: 'default' }).entities.some(e => e.type === 'arc'));

  // Convex edge refusal
  const convexEdges = outputOf(sheetPre, 'slotted').brep.edges.filter(e => {
    const p = e.curve.controlPoints;
    return p.length === 2 && Math.abs(p[0][0]) < 1e-4 && Math.abs(p[0][1]) < 1e-4 && Math.abs(p[0][2] - p[1][2]) > 1;
  }).map(e => e.name ?? e.id);
  assert.throws(() => evalDoc([
    ...sheetSlotFeatures,
    { id: 'badEdge', kind: 'dogbone', target: 'slotted', edges: convexEdges, bitDiameter: 4, style: 'minimal' },
  ]), err => err instanceof CadPartError && /CORNER_NOT_CONCAVE/.test(err.message));

  // Rotated plate (vertical in XZ) dogbone check -> exercises general booleanAnalytic path!
  const rotPre = evalDoc([
    { id: 'skP', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [0, 0], max: [60, 50] },
    { id: 'p', kind: 'extrude', sketch: 'skP', height: 8 },
    { id: 'skCut', kind: 'sketch', plane: { origin: [0, -1, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [15, 15], max: [45, 35] },
    { id: 'cut', kind: 'extrude', sketch: 'skCut', height: 10 },
    { id: 'slottedV', kind: 'difference', target: 'p', tool: 'cut' },
  ]);
  const vertEdgesV = outputOf(rotPre, 'slottedV').brep.edges.filter(e => {
    const p = e.curve.controlPoints;
    return p.length === 2 && (Math.abs(p[0][0] - 15) < 1e-4 || Math.abs(p[0][0] - 45) < 1e-4) && (Math.abs(p[0][2] - (-15)) < 1e-4 || Math.abs(p[0][2] - (-35)) < 1e-4) && Math.abs(p[0][1] - p[1][1]) > 1;
  }).map(e => e.name ?? e.id);
  assert.equal(vertEdgesV.length, 4);
  for (const style of ['classic-dogbone', 't-bone', 'minimal']) {
    const rotDb = evalDoc([
      { id: 'skP', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [0, 0], max: [60, 50] },
      { id: 'p', kind: 'extrude', sketch: 'skP', height: 8 },
      { id: 'skCut', kind: 'sketch', plane: { origin: [0, -1, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [15, 15], max: [45, 35] },
      { id: 'cut', kind: 'extrude', sketch: 'skCut', height: 10 },
      { id: 'slottedV', kind: 'difference', target: 'p', tool: 'cut' },
      { id: 'dbV', kind: 'dogbone', target: 'slottedV', edges: vertEdgesV, bitDiameter: 6, style },
    ]);
    assertStrictValid(rotDb, 'dbV');
  }
});
