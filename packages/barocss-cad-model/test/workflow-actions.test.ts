import test from 'node:test';
import assert from 'node:assert/strict';
import { withNode } from '../src/doc/graph';
import type { SketchNode, StudioDoc } from '../src/doc/types';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { cadCommandRegistry } from '../src/commands/commandRegistry';
import {
  WorkflowActionRegistry,
  createDefaultWorkflowActionRegistry,
  getWorkflowActionSchema,
  listWorkflowActions,
  resolveWorkflowSemanticReference,
  runWorkflowAction,
} from '../src/api';

function makeBox(w: number, d: number, h: number, z0 = 0): StudioDoc {
  const sk: SketchNode = {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-w / 2, -d / 2],
    max: [w / 2, d / 2],
    plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  };
  const d1 = withNode(emptyDoc(), sk);
  return withNode(d1, { kind: 'extrude', sketch: 0, height: h });
}

function makePlateWithHoles(
  w: number,
  d: number,
  h: number,
  holes: readonly { x: number; y: number; r: number }[],
): StudioDoc {
  let doc = makeBox(w, d, h);
  let bodyIdx = doc.nodes.length - 1;
  for (const hole of holes) {
    const sk: SketchNode = {
      kind: 'sketch',
      profile: 'circle',
      center: [hole.x, hole.y],
      radius: hole.r,
      plane: { origin: [0, 0, -1], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    };
    const d1 = withNode(doc, sk);
    const skIdx = d1.nodes.length - 1;
    const d2 = withNode(d1, { kind: 'extrude', sketch: skIdx, height: h + 2 });
    const cylIdx = d2.nodes.length - 1;
    doc = withNode(d2, {
      kind: 'difference',
      parent: { node: bodyIdx, side: 'solid' },
      tool: { node: cylIdx, side: 'solid' },
    });
    bodyIdx = doc.nodes.length - 1;
  }
  return doc;
}

function makeTwinCoplanarTopPadsDoc(): StudioDoc {
  // Base plate z in [0, 6] + two disjoint top pads both ending at z = 14
  let doc = makeBox(80, 40, 6);
  let bodyIdx = doc.nodes.length - 1;
  for (const cx of [-24, 24]) {
    const sk: SketchNode = {
      kind: 'sketch',
      profile: 'rectangle',
      min: [cx - 10, -10],
      max: [cx + 10, 10],
      plane: { origin: [0, 0, 4], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    };
    const d1 = withNode(doc, sk);
    const d2 = withNode(d1, { kind: 'extrude', sketch: d1.nodes.length - 1, height: 10 });
    doc = withNode(d2, {
      kind: 'union',
      left: { node: bodyIdx, side: 'solid' },
      right: { node: d2.nodes.length - 1, side: 'solid' },
    });
    bodyIdx = doc.nodes.length - 1;
  }
  return doc;
}

test('#4850: listWorkflowActions & getWorkflowActionSchema expose all 3 built-in workflows with complete declarative schemas', () => {
  const list = listWorkflowActions();
  const ids = list.map((w) => w.id);
  assert.deepEqual(ids, [
    'assembly_insert_mate_check',
    'bracket_create_and_drawing',
    'enclosure_print_ready',
  ]);

  for (const id of ids) {
    const schema = getWorkflowActionSchema(id);
    assert.ok(schema, `missing schema for ${id}`);
    assert.equal(schema.id, id);
    assert.ok(schema.name.length > 5);
    assert.ok(schema.description.length > 20);
    assert.ok(schema.parameters.length >= 4, `${id}: expected >= 4 parameters`);
    assert.ok(schema.semanticInputs.length >= 2, `${id}: expected >= 2 semanticInputs`);
    assert.ok(schema.steps.length >= 4, `${id}: expected >= 4 steps`);
    assert.ok(schema.completionGates.length >= 3, `${id}: expected >= 3 completionGates`);
  }

  assert.equal(getWorkflowActionSchema('nonexistent_workflow'), null);
});

test('#4850: assembly_insert_mate_check completes end-to-end (insert -> semantic resolve -> mate -> interference & BOM -> gates)', () => {
  // 1. Default run on emptyDoc() with coincident mate
  const res = runWorkflowAction(emptyDoc(), 'assembly_insert_mate_check', {
    parameters: {
      componentName: 'sensor_block',
      componentWidth: 36,
      componentDepth: 24,
      componentHeight: 10,
      mateKind: 'coincident',
    },
  });
  assert.equal(res.ok, true, `unexpected failure: ${JSON.stringify(res.refusal)}`);
  assert.equal(res.rolledBack, false);
  assert.equal(res.dryRun, false);
  assert.equal(res.stepReceipts.length, 5);
  assert.ok(res.stepReceipts.every((s) => s.ok), `step failures: ${JSON.stringify(res.stepReceipts)}`);
  assert.equal(res.gateResults.length, 3);
  assert.ok(res.gateResults.every((g) => g.passed), `gate failures: ${JSON.stringify(res.gateResults)}`);

  assert.ok(res.resolvedReferences.targetFace, 'expected resolved targetFace');
  assert.equal(res.resolvedReferences.targetFace.part, 'base');
  assert.equal(res.resolvedReferences.targetFace.kind, 'plane');
  assert.deepEqual(res.resolvedReferences.targetFace.normal, [0, 0, 1]);

  assert.ok(res.resolvedReferences.componentFace, 'expected resolved componentFace');
  assert.equal(res.resolvedReferences.componentFace.kind, 'plane');
  assert.deepEqual(res.resolvedReferences.componentFace.normal, [0, 0, -1]);

  assert.equal(res.doc.instances?.length, 1);
  assert.equal(res.doc.mates?.length, 1);
  // Base height is 12 mm; coincident mate places component bottom (z=0) onto base top (z=12)
  assert.ok(Math.abs(res.doc.instances![0].position[2] - 12) < 1e-4, `solved Z=${res.doc.instances![0].position[2]}`);
  assert.equal(res.summary?.interferingPairCount, 0);
  assert.ok((res.summary?.bomLineCount as number) >= 1);

  // 2. Distance mate on existing host block with explicit separation = 5 mm
  const host = makeBox(100, 60, 15);
  const distRes = runWorkflowAction(host, 'assembly_insert_mate_check', {
    parameters: {
      componentName: 'spacer_cap',
      componentWidth: 40,
      componentDepth: 30,
      componentHeight: 8,
      mateKind: 'distance',
      mateDistance: 5,
    },
  });
  assert.equal(distRes.ok, true, `distance mate failed: ${JSON.stringify(distRes.refusal)}`);
  assert.equal(distRes.summary?.interferingPairCount, 0);
  assert.ok(Math.abs(distRes.doc.instances![0].position[2] - 20) < 1e-4, `expected Z=20, got ${distRes.doc.instances![0].position[2]}`);
});

test('#4850: bracket_create_and_drawing completes end-to-end for L-bracket and flat plate with exact volume, semantic refs, and drawing sheet', () => {
  // 1. L-bracket
  const lRes = runWorkflowAction(emptyDoc(), 'bracket_create_and_drawing', {
    parameters: {
      style: 'l_bracket',
      width: 80,
      depth: 50,
      thickness: 8,
      flangeHeight: 40,
      holeDiameter: 6,
      holeInset: 12,
      sheetSize: 'A4',
    },
  });
  assert.equal(lRes.ok, true, `L-bracket failed: ${JSON.stringify(lRes.refusal)}`);
  assert.equal(lRes.stepReceipts.length, 4);
  assert.ok(lRes.stepReceipts.every((s) => s.ok));
  assert.equal(lRes.gateResults.length, 3);
  assert.ok(lRes.gateResults.every((g) => g.passed));

  // Closed-form volume: base (80*50*8) + flange above base (80*8*(40-8)) - 2 through-holes (2 * pi * 3^2 * 8)
  const expectedLVol = 80 * 50 * 8 + 80 * 8 * 32 - 2 * Math.PI * 9 * 8;
  const actualLVol = Number(lRes.summary?.volumeMm3);
  assert.ok(Math.abs(actualLVol - expectedLVol) / expectedLVol < 1e-3, `L-bracket vol ${actualLVol} vs ${expectedLVol}`);

  assert.equal(lRes.resolvedReferences.mountingFace.kind, 'plane');
  assert.deepEqual(lRes.resolvedReferences.mountingFace.normal, [0, 0, -1]);
  assert.equal(lRes.resolvedReferences.boltHoles.kind, 'pattern');
  assert.equal(lRes.resolvedReferences.boltHoles.count, 2);
  assert.ok(Math.abs((lRes.resolvedReferences.boltHoles.radiusMm ?? 0) - 3) < 1e-3);
  assert.ok(lRes.doc.drawing, 'expected drawing settings persisted on StudioDoc');
  assert.equal(lRes.doc.drawing?.sheet, 'A4');
  assert.ok((lRes.doc.drawing?.views?.length ?? 0) >= 2);

  // 2. Flat 4-hole mounting plate on A3
  const plateRes = runWorkflowAction(emptyDoc(), 'bracket_create_and_drawing', {
    parameters: {
      style: 'plate',
      width: 100,
      depth: 70,
      thickness: 6,
      holeDiameter: 8,
      holeInset: 14,
      sheetSize: 'A3',
    },
  });
  assert.equal(plateRes.ok, true, `plate failed: ${JSON.stringify(plateRes.refusal)}`);
  const expectedPlateVol = 100 * 70 * 6 - 4 * Math.PI * 16 * 6;
  const actualPlateVol = Number(plateRes.summary?.volumeMm3);
  assert.ok(Math.abs(actualPlateVol - expectedPlateVol) / expectedPlateVol < 1e-3, `plate vol ${actualPlateVol} vs ${expectedPlateVol}`);
  assert.equal(plateRes.resolvedReferences.boltHoles.count, 4);
  assert.equal(plateRes.doc.drawing?.sheet, 'A3');
});

test('#4850: enclosure_print_ready creates watertight shelled enclosure with 4 bosses, passes print gates, and rolls back on gate failure', () => {
  const res = runWorkflowAction(emptyDoc(), 'enclosure_print_ready', {
    parameters: {
      width: 90,
      depth: 60,
      height: 32,
      wallThickness: 2.5,
      bossOuterDiameter: 8,
      bossHoleDiameter: 3.2,
      bossHeight: 12,
      minPrintableWallMm: 1.2,
      bedSizeMm: 220,
    },
  });
  assert.equal(res.ok, true, `enclosure failed: ${JSON.stringify(res.refusal)}`);
  assert.equal(res.stepReceipts.length, 4);
  assert.ok(res.stepReceipts.every((s) => s.ok));
  assert.equal(res.gateResults.length, 4);
  assert.ok(res.gateResults.every((g) => g.passed), `gate failures: ${JSON.stringify(res.gateResults)}`);

  assert.equal(res.resolvedReferences.printBedFace.kind, 'plane');
  assert.deepEqual(res.resolvedReferences.printBedFace.normal, [0, 0, -1]);
  assert.ok(Math.abs((res.resolvedReferences.printBedFace.areaMm2 ?? 0) - 90 * 60) < 1e-2);
  assert.equal(res.resolvedReferences.bossBores.kind, 'pattern');
  assert.equal(res.resolvedReferences.bossBores.count, 4);
  assert.equal(res.summary?.printReady, true);
  assert.equal(res.summary?.trappedCavities, 0);
  assert.ok(Number(res.summary?.thinnestWallMm) >= 1.2);

  // Verify exact closed-form volume of shelled enclosure + 4 hollow bosses
  const ev = evaluateDoc(res.doc, 0, 8, false);
  assert.equal(ev.ok, true);
  if (ev.ok) {
    const expectedVol =
      90 * 60 * 32 -
      (90 - 5) * (60 - 5) * (32 - 2.5) +
      4 * Math.PI * (4 * 4 - 1.6 * 1.6) * 12;
    const actualVol = ev.bodies[0].volume ?? 0;
    assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-3, `enclosure vol ${actualVol} vs ${expectedVol}`);
  }

  // Gate failure: build-plate too small (bedSizeMm = 50 < 90 mm width) rolls back cleanly
  const baseDoc = emptyDoc();
  const failGate = runWorkflowAction(baseDoc, 'enclosure_print_ready', {
    parameters: { width: 90, depth: 60, height: 32, bedSizeMm: 50 },
  });
  assert.equal(failGate.ok, false);
  assert.equal(failGate.rolledBack, true);
  assert.equal(failGate.refusal?.code, 'COMPLETION_GATE_FAILED');
  assert.equal(failGate.doc, baseDoc);
  assert.equal(failGate.gateResults.find((g) => g.gateId === 'build_plate_fit')?.passed, false);
});

test('#4850: strict ambiguity refusal (AMBIGUOUS_SEMANTIC_REF with ranked candidates) and disambiguation loop across cube, plate, coplanar pads, and holes', () => {
  // 1. Symmetric 20x20x20 cube -> 6 equal 400 mm^2 faces for largestPlanarFace MUST refuse!
  const cube = makeBox(20, 20, 20);
  const cubeDirect = resolveWorkflowSemanticReference(cube, 'targetFace', 'largestPlanarFace');
  assert.equal(cubeDirect.ok, false);
  if (!cubeDirect.ok) {
    assert.equal(cubeDirect.code, 'AMBIGUOUS_SEMANTIC_REF');
    assert.equal(cubeDirect.candidates.length, 6, `expected 6 tied cube faces, got ${cubeDirect.candidates.length}`);
    for (const c of cubeDirect.candidates) {
      assert.ok(Math.abs((c.areaMm2 ?? 0) - 400) < 1e-2, `expected 400 mm^2, got ${c.areaMm2}`);
      assert.ok(c.id && c.label && c.reason && c.normal && c.position.length === 3);
    }
  }

  // Running assembly_insert_mate_check with targetFace='largestPlanarFace' on cube refuses atomically & rolls back
  const ambigRun = runWorkflowAction(cube, 'assembly_insert_mate_check', {
    semanticInputs: { targetFace: 'largestPlanarFace' },
  });
  assert.equal(ambigRun.ok, false);
  assert.equal(ambigRun.rolledBack, true);
  assert.equal(ambigRun.doc, cube);
  assert.equal(ambigRun.refusal?.code, 'AMBIGUOUS_SEMANTIC_REF');
  assert.equal(ambigRun.refusal?.candidates?.length, 6);

  // Disambiguation: re-running with explicit disambiguateId from the candidate list succeeds!
  const topCandidate = ambigRun.refusal!.candidates!.find((c) => c.normal && c.normal[2] > 0.99);
  assert.ok(topCandidate, 'expected +Z face among cube candidates');
  const disambigRun = runWorkflowAction(cube, 'assembly_insert_mate_check', {
    parameters: { componentWidth: 12, componentDepth: 12, componentHeight: 6 },
    semanticInputs: {
      targetFace: { query: 'largestPlanarFace', disambiguateId: topCandidate!.id },
    },
  });
  assert.equal(disambigRun.ok, true, `disambiguated run failed: ${JSON.stringify(disambigRun.refusal)}`);
  assert.equal(disambigRun.resolvedReferences.targetFace.faceId, topCandidate!.id);
  assert.equal(disambigRun.resolvedReferences.targetFace.disambiguated, true);

  // 2. 40x30x10 prism -> 2 tied faces (top + bottom at 1200 mm^2) for largestPlanarFace MUST refuse!
  const prism = makeBox(40, 30, 10);
  const prismAmb = resolveWorkflowSemanticReference(prism, 'face', 'largestPlanarFace');
  assert.equal(prismAmb.ok, false);
  if (!prismAmb.ok) {
    assert.equal(prismAmb.code, 'AMBIGUOUS_SEMANTIC_REF');
    assert.equal(prismAmb.candidates.length, 2);
  }

  // 3. Two coplanar top pads at identical Z=14 -> topPlanarFace MUST refuse with 2 candidates!
  const twinPads = makeTwinCoplanarTopPadsDoc();
  const padsAmb = resolveWorkflowSemanticReference(twinPads, 'topPad', 'topPlanarFace');
  assert.equal(padsAmb.ok, false);
  if (!padsAmb.ok) {
    assert.equal(padsAmb.code, 'AMBIGUOUS_SEMANTIC_REF');
    assert.equal(padsAmb.candidates.length, 2);
  }

  // 4. Multi-hole plate: 4 identical bores -> cylindricalBore refuses with 4 candidates; boltHolePattern succeeds with 1 group!
  const fourHolePlate = makePlateWithHoles(80, 60, 8, [
    { x: -25, y: -15, r: 3 },
    { x: 25, y: -15, r: 3 },
    { x: -25, y: 15, r: 3 },
    { x: 25, y: 15, r: 3 },
  ]);
  const boreAmb = resolveWorkflowSemanticReference(fourHolePlate, 'bore', 'cylindricalBore');
  assert.equal(boreAmb.ok, false);
  if (!boreAmb.ok) {
    assert.equal(boreAmb.code, 'AMBIGUOUS_SEMANTIC_REF');
    assert.equal(boreAmb.candidates.length, 4);
  }
  const patOk = resolveWorkflowSemanticReference(fourHolePlate, 'bolts', 'boltHolePattern');
  assert.equal(patOk.ok, true);
  if (patOk.ok) {
    assert.equal(patOk.resolved.kind, 'pattern');
    assert.equal(patOk.resolved.count, 4);
  }

  // 5. Mixed-size hole plate (2x Ø6 + 2x Ø10) -> boltHolePattern refuses with 2 pattern group candidates; radius filter resolves cleanly!
  const mixedPlate = makePlateWithHoles(100, 60, 8, [
    { x: -30, y: -15, r: 3 },
    { x: 30, y: -15, r: 3 },
    { x: -30, y: 15, r: 5 },
    { x: 30, y: 15, r: 5 },
  ]);
  const mixedAmb = resolveWorkflowSemanticReference(mixedPlate, 'bolts', 'boltHolePattern');
  assert.equal(mixedAmb.ok, false);
  if (!mixedAmb.ok) {
    assert.equal(mixedAmb.code, 'AMBIGUOUS_SEMANTIC_REF');
    assert.equal(mixedAmb.candidates.length, 2);
  }
  const mixedFiltered = resolveWorkflowSemanticReference(mixedPlate, 'bolts', {
    query: 'boltHolePattern',
    maxRadiusMm: 3.5,
  });
  assert.equal(mixedFiltered.ok, true);
  if (mixedFiltered.ok) {
    assert.equal(mixedFiltered.resolved.count, 2);
    assert.ok(Math.abs((mixedFiltered.resolved.radiusMm ?? 0) - 3) < 1e-3);
  }
});

test('#4850: unresolved semantic refs, invalid parameters, dryRun non-mutation, and custom WorkflowActionRegistry', () => {
  const plate = makeBox(60, 40, 10);

  // 1. Unresolved semantic references with actionable suggestions
  const missingFace = resolveWorkflowSemanticReference(plate, 'face', 'no_such_face_xyz');
  assert.equal(missingFace.ok, false);
  if (!missingFace.ok) {
    assert.equal(missingFace.code, 'UNRESOLVED_SEMANTIC_REF');
    assert.ok((missingFace.suggestions?.length ?? 0) > 0);
  }

  const missingPart = resolveWorkflowSemanticReference(plate, 'face', { query: 'topPlanarFace', part: 'ghost_part' });
  assert.equal(missingPart.ok, false);
  if (!missingPart.ok) {
    assert.equal(missingPart.code, 'UNRESOLVED_SEMANTIC_REF');
    assert.ok(missingPart.suggestions?.includes('base'));
  }

  const noBores = resolveWorkflowSemanticReference(plate, 'holes', 'boltHolePattern');
  assert.equal(noBores.ok, false);
  if (!noBores.ok) assert.equal(noBores.code, 'UNRESOLVED_SEMANTIC_REF');

  // Invalid disambiguateId rejected cleanly
  const cube = makeBox(20, 20, 20);
  const badDisambig = resolveWorkflowSemanticReference(cube, 'face', {
    query: 'largestPlanarFace',
    disambiguateId: 'not_a_real_face',
  });
  assert.equal(badDisambig.ok, false);
  if (!badDisambig.ok) assert.equal(badDisambig.code, 'UNRESOLVED_SEMANTIC_REF');

  // 2. Unknown workflow / parameter typo / invalid bounds / cross-parameter refusals
  const unkWf = runWorkflowAction(plate, 'assembly_insert_mate_chek');
  assert.equal(unkWf.ok, false);
  assert.equal(unkWf.refusal?.code, 'UNKNOWN_WORKFLOW');
  assert.deepEqual(unkWf.refusal?.suggestions, ['assembly_insert_mate_check']);

  const badParamTypo = runWorkflowAction(plate, 'assembly_insert_mate_check', {
    parameters: { compWidth: 30 },
  });
  assert.equal(badParamTypo.ok, false);
  assert.equal(badParamTypo.refusal?.code, 'INVALID_WORKFLOW_PARAMS');

  const badSemKey = runWorkflowAction(plate, 'assembly_insert_mate_check', {
    semanticInputs: { targetFac: 'topPlanarFace' },
  });
  assert.equal(badSemKey.ok, false);
  assert.equal(badSemKey.refusal?.code, 'INVALID_SEMANTIC_INPUT_KEY');
  assert.deepEqual(badSemKey.refusal?.suggestions, ['targetFace']);

  for (const [wfId, params] of [
    ['assembly_insert_mate_check', { componentWidth: -5 }],
    ['assembly_insert_mate_check', { componentWidth: Number.NaN }],
    ['assembly_insert_mate_check', { componentWidth: Number.POSITIVE_INFINITY }],
    ['assembly_insert_mate_check', { mateKind: 'welded_bogus' }],
    ['bracket_create_and_drawing', { width: 20, depth: 20, holeDiameter: 10, holeInset: 10 }],
    ['bracket_create_and_drawing', { width: 80, depth: 50, holeDiameter: 12, holeInset: 4 }],
    ['enclosure_print_ready', { bossOuterDiameter: 6, bossHoleDiameter: 5.5 }],
    ['enclosure_print_ready', { height: 20, wallThickness: 3, bossHeight: 19 }],
  ] as const) {
    const r = runWorkflowAction(emptyDoc(), wfId, { parameters: params });
    assert.equal(r.ok, false, `expected refusal for ${wfId} ${JSON.stringify(params)}`);
    assert.equal(r.refusal?.code, 'INVALID_WORKFLOW_PARAMS', `got ${r.refusal?.code}: ${r.refusal?.message}`);
    assert.equal(r.rolledBack, true);
  }

  // Disallowed semantic query kind for input (e.g. boltHolePattern on planar targetFace) & non-finite query options
  const disallowedQuery = runWorkflowAction(plate, 'assembly_insert_mate_check', {
    semanticInputs: { targetFace: 'boltHolePattern' },
  });
  assert.equal(disallowedQuery.ok, false);
  assert.equal(disallowedQuery.refusal?.code, 'INVALID_SEMANTIC_QUERY');
  assert.equal(disallowedQuery.rolledBack, true);

  const badQueryRange = resolveWorkflowSemanticReference(plate, 'bore', {
    query: 'cylindricalBore',
    minRadiusMm: 8,
    maxRadiusMm: 4,
  });
  assert.equal(badQueryRange.ok, false);
  if (!badQueryRange.ok) assert.equal(badQueryRange.code, 'INVALID_SEMANTIC_QUERY');

  // Interference completion gate rollback: inserting a second component onto the exact same occupied top face fails zero_interference gate!
  const firstInsert = runWorkflowAction(plate, 'assembly_insert_mate_check', {
    parameters: { componentName: 'part_a', componentWidth: 30, componentDepth: 20, componentHeight: 8 },
  });
  assert.equal(firstInsert.ok, true);
  const collidingInsert = runWorkflowAction(firstInsert.doc, 'assembly_insert_mate_check', {
    parameters: { componentName: 'part_b', componentWidth: 30, componentDepth: 20, componentHeight: 8 },
  });
  assert.equal(collidingInsert.ok, false);
  assert.equal(collidingInsert.rolledBack, true);
  assert.equal(collidingInsert.refusal?.code, 'COMPLETION_GATE_FAILED');
  assert.equal(collidingInsert.gateResults.find((g) => g.gateId === 'zero_interference')?.passed, false);
  assert.equal(collidingInsert.doc, firstInsert.doc);

  // Wall thickness completion gate rollback: enclosure with wallThickness=1.0 vs minPrintableWallMm=2.0
  const thinWallFail = runWorkflowAction(emptyDoc(), 'enclosure_print_ready', {
    parameters: { wallThickness: 1.0, minPrintableWallMm: 2.0 },
  });
  assert.equal(thinWallFail.ok, false);
  assert.equal(thinWallFail.rolledBack, true);
  assert.equal(thinWallFail.refusal?.code, 'COMPLETION_GATE_FAILED');
  assert.equal(thinWallFail.gateResults.find((g) => g.gateId === 'wall_thickness_ok')?.passed, false);

  // 3. dryRun=true evaluates all steps & gates but leaves caller's document untouched
  const dry = runWorkflowAction(plate, 'assembly_insert_mate_check', { dryRun: true });
  assert.equal(dry.ok, true, `dryRun failed: ${JSON.stringify(dry.refusal)}`);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.doc, plate);
  assert.equal(dry.revisionAfter, dry.revisionBefore);
  assert.equal(dry.stepReceipts.length, 5);
  assert.ok(dry.gateResults.every((g) => g.passed));

  // 4. Isolated WorkflowActionRegistry supports custom workflow registration alongside defaults
  const customReg: WorkflowActionRegistry = createDefaultWorkflowActionRegistry();
  assert.equal(customReg.has('assembly_insert_mate_check'), true);
  customReg.register({
    id: 'custom_smoke_box',
    name: 'Custom Smoke Box',
    description: 'Builds a simple 10x10x10 box via CadCommandRegistry.',
    category: 'modeling',
    parameters: [{ name: 'size', kind: 'length_mm', description: 'Edge length', default: 10, minimum: 1, maximum: 100 }],
    semanticInputs: [],
    steps: [{ id: 'make', commandId: 'sketch.rectangle+extrude', description: 'Build box.' }],
    completionGates: [{ id: 'has_body', description: 'Produces 1 solid.', required: true }],
    execute: ({ parameters, commandRegistry }) => {
      const s = Number(parameters.size);
      const sk = commandRegistry.execute({ doc: emptyDoc() }, 'sketch.rectangle', { min: [0, 0], max: [s, s], plane: 'xy' });
      if (!sk.ok) return { ok: false, doc: emptyDoc(), resolvedReferences: {}, stepReceipts: [], gateResults: [], refusal: sk.refusal };
      const ext = commandRegistry.execute({ doc: sk.doc }, 'extrude', { sketch: 0, height: s });
      if (!ext.ok) return { ok: false, doc: emptyDoc(), resolvedReferences: {}, stepReceipts: [], gateResults: [], refusal: ext.refusal };
      return {
        ok: true,
        doc: ext.doc,
        resolvedReferences: {},
        stepReceipts: [{ stepIndex: 0, stepId: 'make', commandId: 'sketch.rectangle+extrude', ok: true, summary: 'Built box', warnings: [] }],
        gateResults: [{ gateId: 'has_body', description: '1 solid', required: true, passed: ext.bodyCount === 1, detail: 'ok' }],
        refusal: null,
      };
    },
  });
  const customRun = runWorkflowAction(emptyDoc(), 'custom_smoke_box', { parameters: { size: 15 }, registry: cadCommandRegistry }, customReg);
  assert.equal(customRun.ok, true);
  assert.equal(customRun.doc.nodes.length, 2);

  // 5. R2 Critic regressions:
  // (a) Duplicate WorkflowActionRegistry.register() refuses by default and allows explicit { overwrite: true }
  assert.throws(
    () => customReg.register({ ...customReg.get('bracket_create_and_drawing')! }),
    /already registered/i,
  );
  assert.doesNotThrow(() => customReg.register({ ...customReg.get('custom_smoke_box')! }, { overwrite: true }));

  // (b) Non-empty initialDoc refusal on bracket_create_and_drawing & enclosure_print_ready unless replaceDocument=true
  const populatedDoc = firstInsert.doc;
  for (const wfId of ['bracket_create_and_drawing', 'enclosure_print_ready'] as const) {
    const refused = runWorkflowAction(populatedDoc, wfId);
    assert.equal(refused.ok, false, `${wfId} must refuse non-empty doc by default`);
    assert.equal(refused.rolledBack, true);
    assert.equal(refused.refusal?.code, 'NON_EMPTY_DOCUMENT');
    assert.equal(refused.doc, populatedDoc);
    assert.equal(refused.doc.instances?.length, 1);

    const replaced = runWorkflowAction(populatedDoc, wfId, { parameters: { replaceDocument: true } });
    assert.equal(replaced.ok, true, `${wfId} with replaceDocument=true failed: ${JSON.stringify(replaced.refusal)}`);
    assert.equal(replaced.rolledBack, false);
  }

  // (c) Nested subassembly world-transform composition (translated + rotated parent -> child stays in world coords, zero false interference; colliding child IS caught!)
  const baseBlock = makeBox(80, 50, 12);
  const innerCube = makeBox(20, 20, 20);
  const farSubDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [{ id: 'inner_cube', name: 'inner_cube', doc: innerCube, position: [10, 0, 0], rotation: [0, 0, 0] }],
  };
  const docWithFarSub: StudioDoc = {
    ...baseBlock,
    instances: [{ id: 'far_sub', name: 'far_sub', doc: farSubDoc, position: [200, 0, 0], rotation: [0, 0, 90] }],
  };
  const farSubRun = runWorkflowAction(docWithFarSub, 'assembly_insert_mate_check', {
    parameters: { componentName: 'top_cap', componentWidth: 30, componentDepth: 20, componentHeight: 8 },
  });
  assert.equal(farSubRun.ok, true, `nested far subassembly should have 0 interference: ${JSON.stringify(farSubRun.refusal)}`);
  assert.equal(farSubRun.summary?.interferingPairCount, 0);

  // Rotated parent moves child at local [0, -100, 0] via rotZ(90) -> [+100, 0, 0]; with parent at [-100, 0, 0], child lands at [0, 0, 0] colliding with base!
  const collidingSubDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [{ id: 'inner_cube', name: 'inner_cube', doc: innerCube, position: [0, -100, 0], rotation: [0, 0, 0] }],
  };
  const docWithRotatedCollision: StudioDoc = {
    ...baseBlock,
    instances: [{ id: 'rot_sub', name: 'rot_sub', doc: collidingSubDoc, position: [-100, 0, 0], rotation: [0, 0, 90] }],
  };
  const rotCollisionRun = runWorkflowAction(docWithRotatedCollision, 'assembly_insert_mate_check', {
    parameters: { componentName: 'top_cap', componentWidth: 30, componentDepth: 20, componentHeight: 8 },
  });
  assert.equal(rotCollisionRun.ok, false, 'rotated nested subassembly colliding at world origin must fail zero_interference gate');
  assert.equal(rotCollisionRun.refusal?.code, 'COMPLETION_GATE_FAILED');
  assert.equal(rotCollisionRun.gateResults.find((g) => g.gateId === 'zero_interference')?.passed, false);

  // (d) Stale disambiguateId on a unique match & malformed normal array length must refuse cleanly
  const staleDisambig = resolveWorkflowSemanticReference(cube, 'face', {
    query: 'topPlanarFace',
    disambiguateId: 'n999.stale',
  });
  assert.equal(staleDisambig.ok, false);
  if (!staleDisambig.ok) assert.equal(staleDisambig.code, 'UNRESOLVED_SEMANTIC_REF');

  const badNormalLen = resolveWorkflowSemanticReference(cube, 'face', {
    query: 'topPlanarFace',
    normal: [0, 0] as unknown as readonly [number, number, number],
  });
  assert.equal(badNormalLen.ok, false);
  if (!badNormalLen.ok) assert.equal(badNormalLen.code, 'INVALID_SEMANTIC_QUERY');
});
