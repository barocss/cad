// #1441: PCB revision replacement must never delete (or list as a removed board component) an unrelated
// occurrence that shares the document root with a root-imported PCB assembly. Visibility is not an ownership signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { PartInstance, StudioDoc } from '../src/doc/types';
import { encodeStudioFile, readStudioWorkingCopy } from '../src/engine/container';
import { rectanglePart } from '../src/engine/doc';
import { importStudioStepAssembly } from '../src/engine/stepAssembly';
import { applyCommand, createCommandStack, redo, undo, canUndo, type CommandStackState } from '../src/history/commandStack';
import { canonical } from '../src/util/revision';
import {
  applyPcbRevisionReplacement,
  comparePcbRevisions,
  parsePcbStepManifest,
  type PcbStepManifest,
} from '../src/assembly';

const REVISION_DIR = resolve(import.meta.dirname, 'fixtures/pcb-revision-diff');
const FIT_DIR = resolve(import.meta.dirname, 'fixtures/pcb-enclosure-fit');
const KICAD_DIR = resolve(import.meta.dirname, 'fixtures/kicad-step-reference');

const BOARD_REFDES = ['J1', 'U1', 'K1', 'K2', 'U2'];

function loadManifest(dir: string, file: string): PcbStepManifest {
  return parsePcbStepManifest(readFileSync(join(dir, file), 'utf8'));
}

function importStepDoc(dir: string, file: string, revLabel: string): StudioDoc {
  const imported = importStudioStepAssembly(readFileSync(join(dir, file), 'utf8'), file);
  assert.ok(imported, `Expected STEP assembly import for ${file}`);
  return {
    ...imported.doc,
    instances: (imported.doc.instances ?? []).map(inst => ({
      ...inst,
      part: { id: inst.part?.id ?? inst.id, rev: revLabel },
    })),
  };
}

/** Independent 8×7×6 mm rectangular extrusion at X=120 mm with its own part ID (not in either board manifest). */
function probeFixture(hidden: boolean): PartInstance {
  return {
    id: 'probe_fixture',
    name: 'probe_fixture',
    doc: rectanglePart(8, 7, 6),
    position: [120, 0, 0],
    rotation: [0, 0, 0],
    ...(hidden ? { hidden: true } : {}),
    part: { id: 'PROBE-FIXTURE-001', rev: 'A' },
  };
}

async function reopen(doc: StudioDoc): Promise<StudioDoc> {
  const working = await readStudioWorkingCopy(encodeStudioFile(doc));
  assert.ok(!('error' in working), `Expected .bcad to decode: ${'error' in working ? working.error : ''}`);
  return working.doc;
}

async function loadEnclosureBcad(): Promise<StudioDoc> {
  const working = await readStudioWorkingCopy(new Uint8Array(readFileSync(join(FIT_DIR, 'enclosure-ref-v1.bcad'))));
  assert.ok(!('error' in working));
  return working.doc;
}

function fixtureOf(doc: StudioDoc): PartInstance | undefined {
  return (doc.instances ?? []).find(i => i.id === 'probe_fixture');
}

function assertFixturePreserved(actual: PartInstance | undefined, expected: PartInstance, where: string) {
  assert.ok(actual, `${where}: probe_fixture must still be present`);
  assert.equal(actual.id, expected.id, `${where}: ID`);
  assert.equal(canonical(actual.doc), canonical(expected.doc), `${where}: document`);
  assert.deepEqual(actual.position, expected.position, `${where}: position`);
  assert.deepEqual(actual.rotation, expected.rotation, `${where}: rotation`);
  assert.equal(Boolean(actual.hidden), Boolean(expected.hidden), `${where}: visibility`);
  assert.deepEqual(actual.part, expected.part, `${where}: part identity`);
}

function applyWithHistory(stack: CommandStackState, apply: () => StudioDoc): CommandStackState {
  // Mirrors Studio: the replacement is computed first and only committed as one undo step if it succeeds.
  const next = apply();
  return applyCommand<StudioDoc>(stack, () => next, 'Replace Board');
}

for (const hidden of [true, false]) {
  const label = hidden ? 'hidden' : 'visible';
  test(`#1441 mixed root (${label} unrelated occurrence): preview omits it, Apply preserves it, Undo/Redo and .bcad reopen keep it`, async () => {
    const manifestA = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
    const manifestB = loadManifest(REVISION_DIR, 'ref-board-v2.manifest.json');
    const rootA = importStepDoc(KICAD_DIR, 'ref-board-v1.step', '1.0');
    const fixture = probeFixture(hidden);
    const mixedA = await reopen({
      ...rootA, instances: [...(rootA.instances ?? []), fixture],
      assemblySteps: [{ id: 'install-fixture', name: 'Install fixture', add: [fixture.id] }],
    });
    assert.equal(mixedA.instances?.length, 7, 'save/reopen keeps all seven root occurrences');
    assertFixturePreserved(fixtureOf(mixedA), fixture, 'reopened Rev A');
    const originalCanonical = canonical(mixedA);
    const candidateB = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');

    // Preview: root mode, applicable, only the five board component rows, fixture never listed as removed.
    const diff = comparePcbRevisions({
      currentDoc: mixedA,
      candidateDoc: candidateB,
      manifest: manifestA,
      candidateManifest: manifestB,
      currentRevision: '1.0',
      candidateRevision: '2.0',
    });
    assert.equal(diff.targetMode, 'root-pcb-assembly');
    assert.equal(diff.blocked, false, diff.ambiguities.map(a => a.message).join('; '));
    assert.equal(diff.canApply, true);
    assert.deepEqual([...diff.components.map(c => c.refdes)].sort(), [...BOARD_REFDES].sort());
    assert.equal(diff.summary.componentsRemoved, 0);
    assert.ok(!diff.components.some(c => /probe_fixture/i.test(c.refdes) || /probe_fixture/.test(c.revAOccurrencePath ?? '')));
    assert.deepEqual(diff.preservedOccurrenceIds, ['probe_fixture']);
    assert.equal(diff.summary.holesMoved, 1);
    assert.equal(diff.summary.connectorsMoved, 1);
    assert.equal(diff.summary.componentsHeightChanged, 1);

    // Apply through a command stack (single undo step).
    let stack = createCommandStack<StudioDoc>(mixedA);
    stack = applyWithHistory(stack, () => applyPcbRevisionReplacement({
      currentDoc: mixedA,
      candidateDoc: candidateB,
      manifest: manifestA,
      candidateManifest: manifestB,
      currentRevision: '1.0',
      candidateRevision: '2.0',
      candidateSourceName: 'ref-board-v2.step',
    }).doc);
    const applied = stack.present;
    assert.equal(canonical(mixedA), originalCanonical, 'Apply must not mutate the original document');
    assert.equal(applied.instances?.length, 7, 'six Rev B board occurrences + the preserved fixture');
    assertFixturePreserved(fixtureOf(applied), fixture, 'after Apply');
    assert.equal((applied.instances ?? []).filter(i => i.part?.rev === '2.0').length, 6, 'all board occurrences replaced by Rev B');
    const reDiff = comparePcbRevisions({
      currentDoc: applied,
      candidateDoc: candidateB,
      manifest: manifestB,
      candidateManifest: manifestB,
    });
    assert.equal(reDiff.status, 'no_changes', 'applied board equals Rev B');
    assert.deepEqual(reDiff.preservedOccurrenceIds, ['probe_fixture']);

    // Undo restores the exact original document; Redo restores the applied one.
    stack = undo(stack);
    assert.equal(canonical(stack.present), originalCanonical, 'Undo restores Rev A + fixture exactly');
    stack = redo(stack);
    assert.equal(canonical(stack.present), canonical(applied), 'Redo restores the replaced board + fixture');

    // Fresh .bcad encode / reopen keeps the fixture and the Rev B board.
    const reopened = await reopen(stack.present);
    assert.equal(reopened.instances?.length, 7);
    assertFixturePreserved(fixtureOf(reopened), fixture, 'after .bcad reopen');
    assert.deepEqual(reopened.assemblySteps, mixedA.assemblySteps);
    assert.ok(reopened.assemblySteps?.[0].add.every(id => reopened.instances?.some(i => i.id === id)));
    assert.equal(comparePcbRevisions({ currentDoc: reopened, candidateDoc: candidateB, manifest: manifestB }).status, 'no_changes');
  });

  test(`#1441 mixed root (${label}) without a board manifest: refused, original document and history unchanged`, async () => {
    const rootA = importStepDoc(KICAD_DIR, 'ref-board-v1.step', '1.0');
    const fixture = probeFixture(hidden);
    const mixedA = await reopen({ ...rootA, instances: [...(rootA.instances ?? []), fixture] });
    const originalCanonical = canonical(mixedA);
    const candidateB = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');

    const diff = comparePcbRevisions({ currentDoc: mixedA, candidateDoc: candidateB });
    assert.equal(diff.blocked, true);
    assert.equal(diff.canApply, false);
    const amb = diff.ambiguities.find(a => a.code === 'target_pcb_mixed_root');
    assert.ok(amb, 'Expected target_pcb_mixed_root blocker');
    assert.deepEqual(amb.candidateIds, ['probe_fixture']);
    assert.match(amb.message, /isolate the pcb/i);
    assert.ok(!diff.components.some(c => /probe_fixture/i.test(c.refdes)), 'preview never lists the fixture as a board component');

    let stack = createCommandStack<StudioDoc>(mixedA);
    assert.throws(
      () => { stack = applyWithHistory(stack, () => applyPcbRevisionReplacement({ currentDoc: mixedA, candidateDoc: candidateB }).doc); },
      /refused[\s\S]*isolate the pcb/i,
    );
    assert.equal(canUndo(stack), false, 'refusal records no history entry');
    assert.equal(stack.present, mixedA);
    assert.equal(canonical(mixedA), originalCanonical, 'refusal leaves the original document unchanged');
    const reopened = await reopen(stack.present);
    assert.equal(canonical(reopened.instances), canonical(mixedA.instances));
  });
}

test('#1441 unrelated occurrence mated to a board occurrence is refused (references cannot be preserved)', async () => {
  const manifestA = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
  const rootA = importStepDoc(KICAD_DIR, 'ref-board-v1.step', '1.0');
  const fixture = probeFixture(false);
  const boardId = rootA.instances![0].id;
  const mated: StudioDoc = {
    ...rootA,
    instances: [...(rootA.instances ?? []), fixture],
    mates: [{ id: 'm1', kind: 'coincident', a: { part: 'probe_fixture', face: 'top' }, b: { part: boardId, face: 'top' } }],
  };
  const candidateB = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');
  const diff = comparePcbRevisions({ currentDoc: mated, candidateDoc: candidateB, manifest: manifestA });
  assert.equal(diff.canApply, false);
  assert.ok(diff.ambiguities.some(a => a.code === 'target_pcb_mixed_root' && a.candidateIds?.includes('probe_fixture')));
  assert.throws(() => applyPcbRevisionReplacement({ currentDoc: mated, candidateDoc: candidateB, manifest: manifestA }), /refused/i);
});

test('#1441 board-only root control still applies with Undo/Redo and .bcad reopen', async () => {
  const manifestA = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
  const manifestB = loadManifest(REVISION_DIR, 'ref-board-v2.manifest.json');
  const rootA = await reopen(importStepDoc(KICAD_DIR, 'ref-board-v1.step', '1.0'));
  const originalCanonical = canonical(rootA);
  const candidateB = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');

  for (const manifest of [manifestA, null]) {
    const diff = comparePcbRevisions({ currentDoc: rootA, candidateDoc: candidateB, manifest, candidateManifest: manifest ? manifestB : null });
    assert.equal(diff.targetMode, 'root-pcb-assembly');
    assert.equal(diff.canApply, true, diff.ambiguities.map(a => a.message).join('; '));
    assert.deepEqual(diff.preservedOccurrenceIds, []);
    assert.deepEqual([...diff.components.map(c => c.refdes)].sort(), [...BOARD_REFDES].sort());
  }

  let stack = createCommandStack<StudioDoc>(rootA);
  stack = applyWithHistory(stack, () => applyPcbRevisionReplacement({
    currentDoc: rootA,
    candidateDoc: candidateB,
    manifest: manifestA,
    candidateManifest: manifestB,
    candidateRevision: '2.0',
  }).doc);
  const applied = stack.present;
  assert.equal(canonical(applied.instances), canonical(candidateB.instances), 'board-only root takes Rev B occurrences verbatim');
  stack = undo(stack);
  assert.equal(canonical(stack.present), originalCanonical);
  stack = redo(stack);
  assert.equal(canonical(stack.present), canonical(applied));
  const reopened = await reopen(stack.present);
  assert.equal(comparePcbRevisions({ currentDoc: reopened, candidateDoc: candidateB, manifest: manifestB }).status, 'no_changes');
});

test('#1441 nested-enclosure control: replaces only the PCB sub-assembly, with Undo/Redo and .bcad reopen', async () => {
  const manifestA = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
  const manifestB = loadManifest(REVISION_DIR, 'ref-board-v2.manifest.json');
  const docA = await loadEnclosureBcad();
  const originalCanonical = canonical(docA);
  const candidateB = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');

  const diff = comparePcbRevisions({ currentDoc: docA, candidateDoc: candidateB, manifest: manifestA, candidateManifest: manifestB });
  assert.equal(diff.targetMode, 'nested-pcb-instance');
  assert.equal(diff.targetInstanceId, 'pcb_asm');
  assert.equal(diff.canApply, true);
  assert.equal(diff.preservedOccurrenceIds, undefined);
  assert.deepEqual([...diff.components.map(c => c.refdes)].sort(), [...BOARD_REFDES].sort());

  let stack = createCommandStack<StudioDoc>(docA);
  stack = applyWithHistory(stack, () => applyPcbRevisionReplacement({
    currentDoc: docA,
    candidateDoc: candidateB,
    manifest: manifestA,
    candidateManifest: manifestB,
    candidateRevision: '2.0',
  }).doc);
  const applied = stack.present;
  assert.equal(applied.instances?.length, docA.instances?.length);
  for (const inst of docA.instances ?? []) {
    if (inst.id === 'pcb_asm') continue;
    assert.equal(canonical(applied.instances!.find(i => i.id === inst.id)), canonical(inst), `${inst.id} untouched`);
  }
  assert.equal(applied.instances!.find(i => i.id === 'pcb_asm')?.part?.rev, '2.0');
  stack = undo(stack);
  assert.equal(canonical(stack.present), originalCanonical);
  stack = redo(stack);
  assert.equal(canonical(stack.present), canonical(applied));
  const reopened = await reopen(stack.present);
  assert.equal(
    comparePcbRevisions({ currentDoc: reopened, candidateDoc: candidateB, manifest: manifestB }).status,
    'no_changes',
  );
});

test('#1441 a new Rev B designator cannot claim an existing unrelated fixture', () => {
  const root = importStepDoc(KICAD_DIR, 'ref-board-v1.step', '1.0');
  const candidate = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');
  const incoming = candidate.instances!.find(i => i.name === 'J1')!;
  const fixture = { ...probeFixture(true), name: 'J9' };
  const currentDoc = { ...root, instances: [fixture, ...root.instances!] };
  const candidateDoc = { ...candidate, instances: [...candidate.instances!, { ...incoming, id: 'new-board-part', name: 'J9' }] };
  const manifest = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
  const result = applyPcbRevisionReplacement({ currentDoc, candidateDoc, manifest });
  assert.equal(result.doc.instances![0], fixture);
  assert.equal(result.diff.components.find(c => c.refdes === 'J9')?.kind, 'added');
  assert.ok(result.doc.instances!.some(i => i.id === 'new-board-part'));
  const collision = { ...candidateDoc, instances: [...candidate.instances!, { ...incoming, id: fixture.id, name: 'J9' }] };
  assert.throws(() => applyPcbRevisionReplacement({ currentDoc, candidateDoc: collision, manifest }), /isolate the PCB/i);
});

test('#1441 a hidden duplicate board designator cannot evade the ownership check', () => {
  const root = importStepDoc(KICAD_DIR, 'ref-board-v1.step', '1.0');
  const original = root.instances!.find(i => i.name === 'J1')!;
  const impostor = { ...original, id: 'other-j1', hidden: true };
  const currentDoc = { ...root, instances: [...root.instances!, impostor] };
  const candidateDoc = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');
  const manifest = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
  const diff = comparePcbRevisions({ currentDoc, candidateDoc, manifest });
  assert.equal(diff.canApply, false);
  assert.deepEqual(diff.ambiguities[0]?.candidateIds, [original.id, impostor.id]);
  assert.throws(() => applyPcbRevisionReplacement({ currentDoc, candidateDoc, manifest }), /isolate the PCB/i);
});

test('#1441 hidden board parts remain in the geometry preview', () => {
  const root = importStepDoc(KICAD_DIR, 'ref-board-v1.step', '1.0');
  const currentDoc = { ...root, instances: root.instances!.map(i => i.name === 'U1' ? { ...i, hidden: true } : i) };
  const candidateDoc = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');
  const manifest = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
  const diff = comparePcbRevisions({ currentDoc, candidateDoc, manifest, currentEvaluated: {} });
  assert.equal(diff.canApply, true);
  assert.equal(diff.summary.componentsHeightChanged, 1);
  assert.equal(diff.summary.componentsAdded, 0);
  assert.equal(currentDoc.instances.find(i => i.name === 'U1')?.hidden, true);
});

test('#1441 an unrelated multi-part STEP assembly remains outside the root PCB target', () => {
  const root = importStepDoc(KICAD_DIR, 'ref-board-v1.step', '1.0');
  const candidateDoc = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');
  const fixture = {
    ...probeFixture(false),
    doc: { ...root, instances: root.instances!.filter(i => i.name === 'K1' || i.name === 'K2') },
  };
  const currentDoc = { ...root, instances: [...root.instances!, fixture] };
  const manifest = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
  const result = applyPcbRevisionReplacement({ currentDoc, candidateDoc, manifest });
  assert.equal(result.targetMode, 'root-pcb-assembly');
  assert.equal(fixtureOf(result.doc), fixture);
  assert.deepEqual(result.doc.instances!.slice(0, -1), candidateDoc.instances);
});
