import assert from 'node:assert/strict';
import test from 'node:test';
import type { StudioDoc } from '../src/doc/types';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc, placeBody } from '../src/engine/evaluate';
import { rotationMatrix } from '../src/engine/placement';
import { encodeStudioFile } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import { addMate, addPart } from '../src/assembly/edit';
import { addAssemblyCut } from '../src/assembly/cuts';
import { tableOf } from '../src/assembly/faces';
import { addInstanceMirror, addInstancePattern } from '../src/assembly/patterns';
import { evaluateTree } from '../src/assembly/instances';
import {
  evaluateLinkedOccurrences,
  insertLinkedDesign,
  LinkedDesignCache,
  refreshLinkedDesigns,
  relinkOccurrence,
  setOccurrenceConfiguration,
} from '../src/assembly/linkedDesign';
import { bomViewOf, deriveBom } from '../src/bom/core';

function assertNear(actual: number, expected: number, tol: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)} > ${tol})`,
  );
}

/** External configurable bracket part with `short` (h=25mm) and `tall` (h=60mm) rows. */
function makeConfigurableBracketDoc(width = 20, depth = 20): StudioDoc {
  return {
    ...emptyDoc(),
    parameters: { W: width, D: depth, H: 25 },
    designTable: {
      version: 1,
      nextRowId: 3,
      defaultConfigurationId: 'cfg_1',
      activeConfigurationId: 'cfg_1',
      rows: [
        {
          rowId: 'cfg_1',
          id: 'short',
          name: 'Short Bracket',
          partNumber: 'BRK-SHORT',
          parameters: { H: 25 },
        },
        {
          rowId: 'cfg_2',
          id: 'tall',
          name: 'Tall Bracket',
          partNumber: 'BRK-TALL',
          parameters: { H: 60 },
        },
      ],
    },
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, { parameter: 'D' }] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: { parameter: 'H' } },
    ],
    outputs: { body: { node: 1, side: 'solid' } },
    bodies: { b1: { material: 'aluminium' } },
  };
}

/** Plate with a through circular bore (radius r) at center (w/2, d/2) for concentric mate testing. */
function makeBoredPlateDoc(w: number, d: number, h: number, boreR: number, prefixId = 'n'): StudioDoc {
  return {
    ...emptyDoc(),
    parameters: { W: w, D: d, H: h, R: boreR },
    nodes: [
      { id: `${prefixId}0`, kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, { parameter: 'D' }] },
      { id: `${prefixId}1`, kind: 'extrude', sketch: 0, height: { parameter: 'H' } },
      { id: `${prefixId}2`, kind: 'hole', parent: { node: 1, side: 'solid' }, center: [w / 2, d / 2], radius: { parameter: 'R' } },
    ],
    outputs: { body: { node: 2, side: 'solid' } },
    bodies: { b1: { material: 'aluminium' } },
  };
}

function makeSimpleBoxDoc(w: number, d: number, h: number): StudioDoc {
  return {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: h },
    ],
    outputs: { body: { node: 1, side: 'solid' } },
    bodies: { b1: { material: 'aluminium' } },
  };
}

test('#3870 AC1: per-occurrence configuration binding (short/tall), (digest, config) B-Rep/TopoKey cache sharing, BOM grouping & Safe Save round-trip', async () => {
  const bracketSource = makeConfigurableBracketDoc(20, 20);
  let asm = emptyDoc();

  // Insert 3 occurrences from the SAME linked design: two 'short' and one 'tall'
  const ins1 = insertLinkedDesign(asm, {
    doc: bracketSource,
    sourceId: 'bracket_ext',
    sourcePath: 'parts/bracket.bcad',
    name: 'Bracket',
    configurationId: 'short',
    position: [0, 0, 0],
    grounded: true,
  });
  asm = ins1.doc;
  assert.equal(ins1.configurationId, 'short');
  assert.equal(ins1.configurationRowId, 'cfg_1');
  assert.equal(ins1.partNumber, 'BRK-SHORT');

  const ins2 = insertLinkedDesign(asm, {
    sourceId: 'bracket_ext', // Reuses registered linkedDesign without duplicating source!
    name: 'Bracket',
    configurationId: 'tall',
    position: [40, 0, 0],
  });
  asm = ins2.doc;
  assert.equal(ins2.configurationId, 'tall');
  assert.equal(ins2.configurationRowId, 'cfg_2');
  assert.equal(ins2.partNumber, 'BRK-TALL');

  const ins3 = insertLinkedDesign(asm, {
    sourceId: 'bracket_ext',
    name: 'Bracket',
    configurationRowId: 'cfg_1', // Bound by immutable rowId -> matches 'short'
    position: [80, 0, 0],
  });
  asm = ins3.doc;
  assert.equal(ins3.configurationId, 'short');
  assert.equal(ins3.configurationRowId, 'cfg_1');

  // 1. Evaluate via (sourceDocumentDigest, configurationId) cache
  const cache = new LinkedDesignCache();
  let evalCalls = 0;
  const evalResult = evaluateLinkedOccurrences(asm, {
    cache,
    evaluate: d => {
      evalCalls++;
      return evaluateDoc(d, 0);
    },
  });

  // Only 2 distinct (digest, config) evaluations for 3 occurrences -> ins3 hits ins1's cached B-Rep & FaceTable!
  assert.equal(evalCalls, 2, 'short occurrences must share cached B-Rep evaluation');
  assert.equal(evalResult.stats.misses, 2);
  assert.equal(evalResult.stats.hits, 1);
  assert.equal(evalResult.occurrences[ins1.occurrenceId].cacheHit, false);
  assert.equal(evalResult.occurrences[ins2.occurrenceId].cacheHit, false);
  assert.equal(evalResult.occurrences[ins3.occurrenceId].cacheHit, true);
  assert.equal(
    evalResult.occurrences[ins3.occurrenceId].evaluation,
    evalResult.occurrences[ins1.occurrenceId].evaluation,
    'identically configured linked occurrences must share the exact cached EvalResult object',
  );
  assert.equal(
    evalResult.occurrences[ins3.occurrenceId].faceTable,
    evalResult.occurrences[ins1.occurrenceId].faceTable,
    'identically configured linked occurrences must share the exact cached TopoKey FaceTable',
  );

  // Exact B-Rep volumes: short = 20*20*25 = 10,000 mm³, tall = 20*20*60 = 24,000 mm³
  const shortEv = evalResult.occurrences[ins1.occurrenceId].evaluation;
  const tallEv = evalResult.occurrences[ins2.occurrenceId].evaluation;
  assert.equal(shortEv.ok, true);
  assert.equal(tallEv.ok, true);
  assertNear(shortEv.bodies[0].volume!, 10_000, 1e-6, 'short B-Rep volume');
  assertNear(tallEv.bodies[0].volume!, 24_000, 1e-6, 'tall B-Rep volume');

  // evaluateTree also deduplicates by (sourceDigest, configurationId)
  let treeEvalCalls = 0;
  const treeMap = await evaluateTree(asm, async d => {
    treeEvalCalls++;
    return evaluateDoc(d, 0);
  });
  // root + short + tall = 3 calls (NOT 4)
  assert.equal(treeEvalCalls, 3);
  assert.equal(treeMap.get(asm.instances![0].doc), treeMap.get(asm.instances![2].doc));

  // 2. BOM aggregates by (componentId, configurationId): 2 distinct lines (short qty=2, tall qty=1)
  const bomView = bomViewOf(asm, d => evaluateDoc(d, 0));
  const bom = deriveBom(bomView);
  assert.equal(bom.lines.length, 2, 'short and tall configurations must form 2 distinct BOM lines');
  const shortLine = bom.lines.find(l => l.configurationId === 'short');
  const tallLine = bom.lines.find(l => l.configurationId === 'tall');
  assert.ok(shortLine && tallLine);
  assert.equal(shortLine.componentId, 'bracket_ext');
  assert.equal(shortLine.configurationRowId, 'cfg_1');
  assert.equal(shortLine.partNumber, 'BRK-SHORT');
  assert.equal(shortLine.qty, 2);
  assertNear(shortLine.mass, 54, 1e-6, 'short line mass (2 * 27g Al)');
  assert.equal(tallLine.componentId, 'bracket_ext');
  assert.equal(tallLine.configurationRowId, 'cfg_2');
  assert.equal(tallLine.partNumber, 'BRK-TALL');
  assert.equal(tallLine.qty, 1);
  assertNear(tallLine.mass, 64.8, 1e-6, 'tall line mass (1 * 64.8g Al)');

  // 3. setOccurrenceConfiguration rebinds ins3 -> tall + parameterOverride without cumulative drift
  const switched = setOccurrenceConfiguration(asm, ins3.occurrenceId, {
    configurationId: 'tall',
    parameterOverrides: { D: 30 },
  });
  assert.equal(switched.configurationId, 'tall');
  const switchedEv = evaluateDoc(switched.doc.instances!.find(i => i.id === ins3.occurrenceId)!.doc, 0);
  assert.equal(switchedEv.ok, true);
  assertNear(switchedEv.bodies[0].volume!, 20 * 30 * 60, 1e-6, 'overridden tall volume');

  // Refusals: unknown configuration & invalid parameter override
  assert.throws(
    () => setOccurrenceConfiguration(asm, ins1.occurrenceId, { configurationId: 'nonexistent' }),
    (err: unknown) => (err as { code?: string })?.code === 'OCCURRENCE_CONFIG_UNKNOWN',
  );
  assert.throws(
    () => setOccurrenceConfiguration(asm, ins1.occurrenceId, { parameterOverrides: { H: Number.NaN } }),
    (err: unknown) => (err as { code?: string })?.code === 'OCCURRENCE_CONFIG_INVALID',
  );

  // 4. Safe Save + readStudioDoc round-trip preserves linkedDesigns & occurrence configs, and rejects bad data
  const bytes = encodeStudioFile(switched.doc);
  const reloaded = readStudioDoc(new TextDecoder().decode(bytes));
  assert.ok('doc' in reloaded, 'reloaded linked-design .bcad must pass validation');
  assert.ok(reloaded.doc.linkedDesigns?.bracket_ext);
  assert.equal(reloaded.doc.instances?.find(i => i.id === ins2.occurrenceId)?.configuration, 'tall');

  const badDoc: StudioDoc = {
    ...asm,
    instanceMirrors: [{ id: 'mir_bad', seed: ins1.occurrenceId, plane: { origin: [0, 0, 0], normal: [0, 0, 0] } }],
  };
  assert.throws(
    () => encodeStudioFile(badDoc),
    (err: unknown) => (err as { code?: string })?.code === 'MIRROR_VALUE',
  );
});

test('#3870 AC2: timeline-safe single-occurrence relink preserves pattern + mirror + mates + cuts, isolates siblings, and surfaces structured diagnostics on incompatibility', () => {
  const basePlate = makeBoredPlateDoc(100, 100, 10, 5);
  const pinPart = makeBoredPlateDoc(20, 20, 15, 5);

  // Build assembly with base plate + two linked occurrences (p1 & p2) of pinPart
  let asm = emptyDoc();
  const baseAdd = addPart(asm, { name: 'Base Plate', doc: basePlate, position: [0, 0, 0], grounded: true });
  asm = baseAdd.doc;

  const p1Ins = insertLinkedDesign(asm, {
    doc: pinPart,
    sourceId: 'pin_v1',
    name: 'Pin Block',
    position: [40, 40, 10],
  });
  asm = p1Ins.doc;

  const p2Ins = insertLinkedDesign(asm, {
    sourceId: 'pin_v1',
    name: 'Sibling Pin Block',
    position: [-40, 40, 10],
    grounded: true,
  });
  asm = p2Ins.doc;

  // Mate p1's bottom face coincident to Base Plate's top face & bore concentric to Base Plate's bore
  const baseTable = tableOf(basePlate);
  const pinTable = tableOf(pinPart);
  const baseCylFace = Object.keys(baseTable).find(k => baseTable[k].kind === 'cylinder')!;
  const pinCylFace = Object.keys(pinTable).find(k => pinTable[k].kind === 'cylinder')!;
  assert.ok(baseCylFace && pinCylFace, 'expected cylindrical bore faces on basePlate and pinPart');

  const m1 = addMate(asm, {
    kind: 'coincident',
    a: { part: baseAdd.id, face: 'n1.top' },
    b: { part: p1Ins.occurrenceId, face: 'n1.bottom' },
  });
  asm = m1.doc;

  const m2 = addMate(asm, {
    kind: 'concentric',
    a: { part: baseAdd.id, face: baseCylFace },
    b: { part: p1Ins.occurrenceId, face: pinCylFace },
  });
  asm = m2.doc;

  // Add BOTH a linear pattern AND a YZ mirror on p1
  const pat = addInstancePattern(asm, {
    seed: p1Ins.occurrenceId,
    kind: 'linear',
    dir: [1, 0, 0],
    spacing: 30,
    count: 3,
  });
  asm = pat.doc;

  const mir = addInstanceMirror(asm, {
    seed: p1Ins.occurrenceId,
    plane: 'yz',
  });
  asm = mir.doc;

  // Add an assembly cut targeting p1
  const cut = addAssemblyCut(asm, {
    name: 'Pin Slot Hole',
    profile: { kind: 'circle', radius: 1.5 },
    at: [44, 44, 25],
    dir: [0, 0, -1],
    depth: 10,
    targets: [p1Ins.occurrenceId],
  });
  asm = cut.doc;

  // Verify driven mirror/pattern copies refuse direct relink
  assert.throws(
    () => relinkOccurrence(asm, mir.copyId, { doc: makeSimpleBoxDoc(20, 20, 20) }),
    (err: unknown) => (err as { code?: string })?.code === 'PATTERN_DRIVEN',
  );

  // (2a) Compatible relink of p1 ONLY -> revised bored plate with different height (25mm) and different feature IDs (r0..r3)
  const pinPartV2 = makeBoredPlateDoc(20, 20, 25, 5, 'r');
  const relinkOk = relinkOccurrence(asm, p1Ins.occurrenceId, {
    doc: pinPartV2,
    sourceId: 'pin_v2',
    name: 'Pin Block V2',
  });

  assert.equal(relinkOk.timelineOrderPreserved, true);
  assert.equal(relinkOk.problems.length, 0, `expected zero solve problems, got ${JSON.stringify(relinkOk.problems)}`);
  assert.equal(relinkOk.retargetedCounts.patterns, 1);
  assert.equal(relinkOk.retargetedCounts.mirrors, 1);
  assert.ok(relinkOk.retargetedCounts.mates >= 2, 'both mates must preserve or geometrically rematch');
  assert.equal(relinkOk.retargetedCounts.assemblyCuts, 1);

  // Timeline order: p1 strictly precedes pat1-1, pat1-2, and mir1-1
  const ids = (relinkOk.doc.instances ?? []).map(i => i.id);
  const idxSeed = ids.indexOf(p1Ins.occurrenceId);
  const idxPat1 = ids.indexOf(`${pat.id}-1`);
  const idxPat2 = ids.indexOf(`${pat.id}-2`);
  const idxMir = ids.indexOf(mir.copyId);
  assert.ok(idxSeed >= 0 && idxPat1 > idxSeed && idxPat2 > idxSeed && idxMir > idxSeed, `timeline order broken: ${ids.join(', ')}`);

  // Both pattern copies & mirror copy received the relinked pinPartV2 geometry (height 25mm, bore R=5)
  const mirCopy = relinkOk.doc.instances!.find(i => i.id === mir.copyId)!;
  const patCopy = relinkOk.doc.instances!.find(i => i.id === `${pat.id}-1`)!;
  assert.equal(mirCopy.linkedDesign?.sourceId, 'pin_v2');
  assert.equal(patCopy.linkedDesign?.sourceId, 'pin_v2');
  const mirEv = evaluateDoc(mirCopy.doc, 0);
  assert.equal(mirEv.ok, true);
  assertNear(mirEv.bodies[0].volume!, (20 * 20 - Math.PI * 25) * 25, 0.2, 'mirrored copy volume matches V2');

  // Mates were geometrically rematched from n1.bottom / pinCylFace -> r1.bottom / v2CylFace
  const v2Table = tableOf(pinPartV2);
  const v2CylFace = Object.keys(v2Table).find(k => v2Table[k].kind === 'cylinder')!;
  assert.ok(
    relinkOk.relinkDiagnostics.some(d => d.featureKind === 'mate' && d.status === 'retargeted' && d.newRef === v2CylFace),
    `expected concentric mate TopoKey to be geometrically rematched to ${v2CylFace}`,
  );

  // Sibling p2 remains completely untouched on pin_v1!
  const siblingP2 = relinkOk.doc.instances!.find(i => i.id === p2Ins.occurrenceId)!;
  assert.equal(siblingP2.linkedDesign?.sourceId, 'pin_v1');
  assert.ok(relinkOk.doc.linkedDesigns?.pin_v1, 'pin_v1 must remain registered while sibling p2 still references it');
  assert.ok(relinkOk.doc.linkedDesigns?.pin_v2);

  // (2b) Incompatible relink: replace p1 with a solid box (NO cylindrical bore for concentric mate m2!)
  const incompatibleBox = makeSimpleBoxDoc(20, 20, 15);
  const relinkBad = relinkOccurrence(asm, p1Ins.occurrenceId, {
    doc: incompatibleBox,
    sourceId: 'solid_no_bore',
  });
  const brokenMateDiags = relinkBad.relinkDiagnostics.filter(
    d => d.featureKind === 'mate' && d.featureId === m2.mate.id && d.status === 'broken' && d.severity === 'error',
  );
  assert.ok(brokenMateDiags.length > 0, 'incompatible concentric mate must emit explicit error RelinkDiagnostic (never silent pass)');
  assert.equal(brokenMateDiags[0].code, 'RELINK_MATE_FACE_MISSING');
  assert.equal(brokenMateDiags[0].oldPath, p1Ins.occurrenceId);
  assert.equal(brokenMateDiags[0].newPath, p1Ins.occurrenceId);
  assert.equal(brokenMateDiags[0].oldRef, pinCylFace);
  assert.equal(
    relinkBad.relinkDiagnostics.some(d => d.featureKind === 'mate' && d.featureId === m2.mate.id && d.status === 'retargeted'),
    false,
    'native part bore must never falsely rematch onto an unrelated assembly-cut cylindrical face',
  );

  // Replacing p1 with a sub-assembly also emits RELINK_CUT_INCOMPATIBLE for the assembly cut targeting p1
  const subAsmReplacement: StudioDoc = {
    ...emptyDoc(),
    instances: [{ id: 'sub_child', name: 'Sub Child', doc: incompatibleBox, position: [0, 0, 0], rotation: [0, 0, 0] }],
  };
  const relinkSubBad = relinkOccurrence(asm, p1Ins.occurrenceId, {
    doc: subAsmReplacement,
    sourceId: 'sub_asm_rep',
  });
  assert.ok(
    relinkSubBad.relinkDiagnostics.some(
      d => d.featureKind === 'assembly-cut' && d.featureId === cut.id && d.status === 'broken' && d.code === 'RELINK_CUT_INCOMPATIBLE',
    ),
    'assembly cut incompatible with sub-assembly relink must emit RELINK_CUT_INCOMPATIBLE diagnostic',
  );
});

test('#3870 AC3: refreshLinkedDesigns batch-updates all configuration occurrences after external design edit and preserves TopoKey mates', () => {
  const basePlate = makeSimpleBoxDoc(120, 60, 10);
  const bracketV1 = makeConfigurableBracketDoc(20, 20);

  let asm = emptyDoc();
  const base = addPart(asm, { name: 'Base', doc: basePlate, position: [0, 0, 0], grounded: true });
  asm = base.doc;

  const shortOcc = insertLinkedDesign(asm, {
    doc: bracketV1,
    sourceId: 'bracket_ext',
    sourcePath: 'parts/bracket.bcad',
    name: 'Bracket Short',
    configurationId: 'short',
    position: [10, 10, 20],
  });
  asm = shortOcc.doc;

  const tallOcc = insertLinkedDesign(asm, {
    sourceId: 'bracket_ext',
    name: 'Bracket Tall',
    configurationId: 'tall',
    position: [60, 10, 20],
  });
  asm = tallOcc.doc;

  // Mate BOTH occurrences' bottom faces coincident to Base's top face (z = 10)
  asm = addMate(asm, {
    kind: 'coincident',
    a: { part: base.id, face: 'n1.top' },
    b: { part: shortOcc.occurrenceId, face: 'n1.bottom' },
  }).doc;
  asm = addMate(asm, {
    kind: 'coincident',
    a: { part: base.id, face: 'n1.top' },
    b: { part: tallOcc.occurrenceId, face: 'n1.bottom' },
  }).doc;

  // External source design is edited: base width changes from 20 mm -> 30 mm
  const bracketV2 = makeConfigurableBracketDoc(30, 20);
  const refreshed = refreshLinkedDesigns(asm, { bracket_ext: bracketV2 });

  assert.deepEqual(refreshed.refreshedDesignIds, ['bracket_ext']);
  assert.deepEqual(refreshed.updatedOccurrences, [shortOcc.occurrenceId, tallOcc.occurrenceId]);
  assert.equal(refreshed.problems.length, 0, 'existing TopoKey mates must remain solved after refresh');
  assert.ok(
    !refreshed.relinkDiagnostics.some(d => d.status === 'broken'),
    `expected no broken diagnostics on compatible refresh, got ${JSON.stringify(refreshed.relinkDiagnostics)}`,
  );

  // Both configuration occurrences reflect updated width=30 while keeping their own short (25) vs tall (60) heights!
  const sInst = refreshed.doc.instances!.find(i => i.id === shortOcc.occurrenceId)!;
  const tInst = refreshed.doc.instances!.find(i => i.id === tallOcc.occurrenceId)!;
  const sEv = evaluateDoc(sInst.doc, 0);
  const tEv = evaluateDoc(tInst.doc, 0);
  assert.equal(sEv.ok, true);
  assert.equal(tEv.ok, true);
  assertNear(sEv.bodies[0].volume!, 30 * 20 * 25, 1e-6, 'refreshed short volume = 15,000 mm³');
  assertNear(tEv.bodies[0].volume!, 30 * 20 * 60, 1e-6, 'refreshed tall volume = 36,000 mm³');
  // Mates kept both occurrences seated at z = 10 mm
  assertNear(sInst.position[2], 10, 1e-6, 'short occurrence z preserved by coincident mate');
  assertNear(tInst.position[2], 10, 1e-6, 'tall occurrence z preserved by coincident mate');
});

test('#3870 review hardening: sibling linkedDesigns clobber guard, nested sub-assembly & local-only mates, rotated-seed handed mirror, and refresh cut diagnostics', async () => {
  const partA = makeConfigurableBracketDoc(20, 20);
  const partB = makeConfigurableBracketDoc(35, 20);

  // 1. Clobber guards on insertLinkedDesign & relinkOccurrence
  let asm = emptyDoc();
  const occ1 = insertLinkedDesign(asm, { doc: partA, sourceId: 'brk', name: 'B1', configurationId: 'short', position: [0, 0, 0] });
  asm = occ1.doc;
  const occ2 = insertLinkedDesign(asm, { sourceId: 'brk', name: 'B2', configurationId: 'tall', position: [50, 0, 0] });
  asm = occ2.doc;

  assert.throws(
    () => insertLinkedDesign(asm, { doc: partB, sourceId: 'brk', name: 'ClobberAttempt' }),
    (err: unknown) => (err as { code?: string })?.code === 'LINKED_DESIGN_INVALID',
    'insertLinkedDesign must refuse overwriting existing linkedDesigns[sourceId] with a different document',
  );
  assert.throws(
    () => relinkOccurrence(asm, occ1.occurrenceId, { doc: partB, sourceId: 'brk' }),
    (err: unknown) => (err as { code?: string })?.code === 'RELINK_INVALID',
    'relinkOccurrence must refuse clobbering linkedDesigns[sourceId] still referenced by sibling occ2',
  );

  // 2a. Nested sub-assembly mate path (sub/child1) preserved on compatible refresh, broken when child1 vanishes
  const basePlate = makeSimpleBoxDoc(120, 60, 10);
  const childBox = makeSimpleBoxDoc(15, 15, 10);
  const subV1: StudioDoc = {
    ...emptyDoc(),
    instances: [{ id: 'child1', name: 'Child 1', doc: childBox, position: [0, 0, 0], rotation: [0, 0, 0] }],
  };
  const subV2: StudioDoc = {
    ...emptyDoc(),
    instances: [{ id: 'child1', name: 'Child 1', doc: makeSimpleBoxDoc(18, 18, 12), position: [0, 0, 0], rotation: [0, 0, 0] }],
  };
  const subBroken: StudioDoc = {
    ...emptyDoc(),
    instances: [{ id: 'renamed_child', name: 'Renamed', doc: childBox, position: [0, 0, 0], rotation: [0, 0, 0] }],
  };
  let subAsm = addPart(emptyDoc(), { name: 'Base', doc: basePlate, position: [0, 0, 0], grounded: true }).doc;
  const subIns = insertLinkedDesign(subAsm, { doc: subV1, sourceId: 'sub_link', name: 'Sub', position: [10, 10, 20] });
  subAsm = subIns.doc;
  const nestedMate = addMate(subAsm, {
    kind: 'coincident',
    a: { part: 'p1', face: 'n1.top' },
    b: { part: `${subIns.occurrenceId}/child1`, face: 'n1.bottom' },
  });
  subAsm = nestedMate.doc;

  const subRefreshed = refreshLinkedDesigns(subAsm, { sub_link: subV2 });
  assert.equal(subRefreshed.problems.length, 0);
  assert.ok(
    !subRefreshed.relinkDiagnostics.some(d => d.status === 'broken'),
    `nested sub-assembly mate must not falsely break on compatible refresh: ${JSON.stringify(subRefreshed.relinkDiagnostics)}`,
  );

  const subRelinkedBroken = relinkOccurrence(subAsm, subIns.occurrenceId, { doc: subBroken, sourceId: 'sub_broken' });
  assert.ok(
    subRelinkedBroken.relinkDiagnostics.some(
      d => d.featureKind === 'mate' && d.featureId === nestedMate.mate.id && d.status === 'broken' && d.oldPath === `${subIns.occurrenceId}/child1`,
    ),
    'vanished nested child path must emit explicit broken mate diagnostic',
  );

  // 2b. local-only datum plane mate (`local:xy`) preserved across relinkOccurrence
  let isoAsm = addPart(emptyDoc(), { name: 'Base', doc: basePlate, position: [0, 0, 0], grounded: true }).doc;
  const isoIns = insertLinkedDesign(isoAsm, {
    doc: makeSimpleBoxDoc(20, 20, 10),
    sourceId: 'iso_v1',
    name: 'Isolated Part',
    position: [10, 10, 20],
    frameIsolation: 'local-only',
  });
  isoAsm = isoIns.doc;
  isoAsm = addMate(isoAsm, {
    kind: 'coincident',
    a: { part: 'p1', face: 'n1.top' },
    b: { part: isoIns.occurrenceId, face: 'local:xy' },
  }).doc;
  const isoRelink = relinkOccurrence(isoAsm, isoIns.occurrenceId, {
    doc: makeSimpleBoxDoc(25, 25, 12),
    sourceId: 'iso_v2',
  });
  assert.equal(isoRelink.problems.length, 0);
  assert.ok(
    !isoRelink.relinkDiagnostics.some(d => d.status === 'broken'),
    `local-only datum mate must remain preserved on relink: ${JSON.stringify(isoRelink.relinkDiagnostics)}`,
  );

  // 3. Opposite-hand `handed: true` mirror + rotated seed (90 deg Z) across YZ plane gives exact world mirror
  const asymDoc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [2, 0], max: [10, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
    ],
    outputs: { body: { node: 1, side: 'solid' } },
  };
  const mirAsm = insertLinkedDesign(emptyDoc(), {
    sourceId: 'asym_arm',
    name: 'Asym Arm',
    doc: asymDoc,
    position: [30, 0, 0],
    rotation: [0, 0, 90],
    grounded: true,
  }).doc;
  // Seed local centroid is [6, 5, 5]; rotated +90 deg Z -> [-5, 6, 5]; translated +[30, 0, 0] -> world [25, 6, 5]
  // Exact YZ (x=0) mirror reflection of world [25, 6, 5] MUST be [-25, 6, 5]!
  const handedMir = addInstanceMirror(mirAsm, { seed: 'p1', plane: 'yz', handed: true });
  const copy = handedMir.doc.instances!.find(i => i.id === handedMir.copyId)!;
  const linkedEval = evaluateLinkedOccurrences(handedMir.doc);
  assert.notEqual(
    linkedEval.occurrences[handedMir.copyId].cacheKey,
    linkedEval.occurrences.p1.cacheKey,
    'handed: true mirror of a linked part must not alias its seed cacheKey',
  );
  assert.equal(linkedEval.occurrences[handedMir.copyId].cacheHit, false);
  const copyEv = linkedEval.occurrences[handedMir.copyId].evaluation;
  assert.equal(copyEv.ok, true);
  const placedCopy = placeBody(copyEv.bodies[0], rotationMatrix(copy.rotation), copy.position);
  assert.ok(placedCopy.centroid);
  assertNear(placedCopy.centroid[0], -25, 1e-4, 'handed rotated-seed mirror world centroid X');
  assertNear(placedCopy.centroid[1], 6, 1e-4, 'handed rotated-seed mirror world centroid Y');
  assertNear(placedCopy.centroid[2], 5, 1e-4, 'handed rotated-seed mirror world centroid Z');

  // evaluateTree must also keep opposite-hand mirrored linked part distinct from its seed cache entry
  const treeMap = await evaluateTree(handedMir.doc, async d => evaluateDoc(d, 0));
  const treeCopyEv = treeMap.get(copy.doc);
  assert.ok(treeCopyEv?.ok);
  const placedTreeCopy = placeBody(treeCopyEv.bodies[0], rotationMatrix(copy.rotation), copy.position);
  assert.ok(placedTreeCopy.centroid);
  assertNear(placedTreeCopy.centroid[0], -25, 1e-4, 'evaluateTree handed mirror world centroid X');
  assertNear(placedTreeCopy.centroid[1], 6, 1e-4, 'evaluateTree handed mirror world centroid Y');
  assertNear(placedTreeCopy.centroid[2], 5, 1e-4, 'evaluateTree handed mirror world centroid Z');

  // handed: true on a sub-assembly is explicitly refused (never silently ignored)
  assert.throws(
    () => addInstanceMirror(subAsm, { seed: subIns.occurrenceId, plane: 'yz', handed: true }),
    (err: unknown) => (err as { code?: string })?.code === 'MIRROR_VALUE',
  );

  // 4. refreshLinkedDesigns surfaces broken assembly-cut diagnostics when a refreshed linked part becomes a sub-assembly
  let cutAsm = insertLinkedDesign(emptyDoc(), {
    doc: makeSimpleBoxDoc(20, 20, 15),
    sourceId: 'cut_part',
    name: 'Cuttable Part',
    position: [0, 0, 0],
    grounded: true,
  }).doc;
  const cutRes = addAssemblyCut(cutAsm, {
    name: 'Through Bore',
    profile: { kind: 'circle', radius: 2 },
    at: [10, 10, 15],
    dir: [0, 0, -1],
    depth: 10,
    targets: ['p1'],
  });
  cutAsm = cutRes.doc;
  const cutRefreshed = refreshLinkedDesigns(cutAsm, { cut_part: subV1 });
  assert.ok(
    cutRefreshed.relinkDiagnostics.some(
      d => d.featureKind === 'assembly-cut' && d.featureId === cutRes.id && d.status === 'broken' && d.code === 'RELINK_CUT_INCOMPATIBLE',
    ),
    'refreshLinkedDesigns must surface RELINK_CUT_INCOMPATIBLE when refreshed part breaks an assembly cut',
  );
});

test('#4049 regression: orphan linkedDesigns pruned after pattern/mirror seed relink, handed mirror sub-assembly blocked with RELINK_MIRROR_BROKEN, and frameIsolation separated in cacheKey/FaceTable', () => {
  // 1. Orphan linkedDesigns pruning when relinking a single seed that owns a pattern and a mirror
  const pinV1 = makeSimpleBoxDoc(10, 10, 20);
  const pinV2 = makeSimpleBoxDoc(14, 14, 24);
  let patMirDoc = insertLinkedDesign(emptyDoc(), {
    doc: pinV1,
    sourceId: 'pin_v1',
    sourcePath: 'pin_v1.bcad',
    name: 'Pin',
    position: [20, 0, 0],
    grounded: true,
  }).doc;
  patMirDoc = addInstancePattern(patMirDoc, { seed: 'p1', kind: 'linear', dir: [1, 0, 0], spacing: 25, count: 2 }).doc;
  patMirDoc = addInstanceMirror(patMirDoc, { seed: 'p1', plane: 'yz', handed: false }).doc;
  assert.ok(patMirDoc.linkedDesigns?.pin_v1);

  const relinkedPin = relinkOccurrence(patMirDoc, 'p1', {
    doc: pinV2,
    sourceId: 'pin_v2',
    sourcePath: 'pin_v2.bcad',
  });
  assert.equal(
    relinkedPin.doc.linkedDesigns?.pin_v1,
    undefined,
    'old pin_v1 linkedDesign must be pruned once seed and its derived pattern/mirror copies move to pin_v2',
  );
  assert.ok(relinkedPin.doc.linkedDesigns?.pin_v2);
  for (const inst of relinkedPin.doc.instances ?? []) {
    assert.equal(inst.linkedDesign?.sourceId, 'pin_v2', `derived instance ${inst.id} must point to pin_v2`);
  }

  // 2. handed: true mirror on single part replaced by a sub-assembly via relinkOccurrence & refreshLinkedDesigns
  const asymSingle: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [2, 0], max: [10, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
    ],
    outputs: { body: { node: 1, side: 'solid' } },
  };
  let subV2 = emptyDoc();
  subV2 = addPart(subV2, { name: 'Left', doc: asymSingle, position: [0, 0, 0], grounded: true }).doc;
  subV2 = addPart(subV2, { name: 'Right', doc: makeSimpleBoxDoc(4, 4, 4), position: [12, 0, 0], grounded: true }).doc;

  const handedSeedDoc = insertLinkedDesign(emptyDoc(), {
    doc: asymSingle,
    sourceId: 'arm_single',
    name: 'Arm',
    position: [30, 0, 0],
    grounded: true,
  }).doc;
  const handedMirRes = addInstanceMirror(handedSeedDoc, { seed: 'p1', plane: 'yz', handed: true });
  assert.ok(handedMirRes.doc.instances!.some(i => i.mirror?.id === handedMirRes.id));

  // 2a. relinkOccurrence -> sub-assembly must emit RELINK_MIRROR_BROKEN & refuse distorted H*R*F copy
  const relinkHandedSub = relinkOccurrence(handedMirRes.doc, 'p1', {
    doc: subV2,
    sourceId: 'arm_sub',
  });
  assert.equal(relinkHandedSub.retargetedCounts.mirrors, 0);
  assert.equal(
    relinkHandedSub.doc.instances!.some(i => i.mirror?.id === handedMirRes.id),
    false,
    'handed: true mirror must not emit a mis-rotated H*R*F occurrence for a sub-assembly seed',
  );
  assert.ok(
    relinkHandedSub.relinkDiagnostics.some(
      d => d.featureKind === 'mirror' && d.featureId === handedMirRes.id && d.severity === 'error' && d.status === 'broken' && d.code === 'RELINK_MIRROR_BROKEN',
    ),
    `expected RELINK_MIRROR_BROKEN diagnostic on relinkOccurrence: ${JSON.stringify(relinkHandedSub.relinkDiagnostics)}`,
  );

  // 2b. refreshLinkedDesigns -> sub-assembly must also emit RELINK_MIRROR_BROKEN & drop distorted copy
  const refreshHandedSub = refreshLinkedDesigns(handedMirRes.doc, { arm_single: subV2 });
  assert.equal(
    refreshHandedSub.doc.instances!.some(i => i.mirror?.id === handedMirRes.id),
    false,
    'refreshLinkedDesigns must not emit a mis-rotated H*R*F occurrence for a sub-assembly seed',
  );
  assert.ok(
    refreshHandedSub.relinkDiagnostics.some(
      d => d.featureKind === 'mirror' && d.featureId === handedMirRes.id && d.severity === 'error' && d.status === 'broken' && d.code === 'RELINK_MIRROR_BROKEN',
    ),
    `expected RELINK_MIRROR_BROKEN diagnostic on refreshLinkedDesigns: ${JSON.stringify(refreshHandedSub.relinkDiagnostics)}`,
  );

  // 3. Same (sourceId, configurationId) with local-only vs shared must produce distinct cacheKeys and exact FaceTables
  const sharedPart = makeSimpleBoxDoc(20, 20, 10);
  let isoMixDoc = insertLinkedDesign(emptyDoc(), {
    doc: sharedPart,
    sourceId: 'block_shared_iso',
    name: 'Block Local',
    position: [0, 0, 0],
    grounded: true,
    frameIsolation: 'local-only',
  }).doc;
  const occ2Ins = insertLinkedDesign(isoMixDoc, {
    sourceId: 'block_shared_iso',
    name: 'Block Shared',
    position: [40, 0, 0],
    grounded: true,
    frameIsolation: 'shared',
  });
  isoMixDoc = occ2Ins.doc;

  const evalMix = evaluateLinkedOccurrences(isoMixDoc);
  const occ1 = evalMix.occurrences.p1;
  const occ2 = evalMix.occurrences[occ2Ins.occurrenceId];
  assert.ok(occ1 && occ2);
  assert.notEqual(occ1.cacheKey, occ2.cacheKey, 'local-only and shared occurrences must have distinct cacheKeys');
  assert.equal(occ1.cacheHit, false);
  assert.equal(occ2.cacheHit, false);
  assert.ok(Object.keys(occ1.faceTable).some(k => k.startsWith('local:')), 'local-only occurrence must expose local:* datums');
  assert.ok(Object.keys(occ2.faceTable).some(k => k.startsWith('origin:')), 'shared occurrence must expose origin:* datums');
  assert.ok(!Object.keys(occ2.faceTable).some(k => k.startsWith('local:')), 'shared occurrence must not expose local:* datums');
});
