import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { StudioDoc } from '../src/doc/types';
import { encodeStudioFile, readStudioWorkingCopy } from '../src/engine/container';
import { emptyDoc } from '../src/engine/doc';
import { importStudioStepAssembly } from '../src/engine/stepAssembly';
import { canonical } from '../src/util/revision';
import {
  applyPcbRevisionReplacement,
  checkPcbEnclosureFit,
  comparePcbRevisions,
  computePcbBoardContentKey,
  createPcbFitInspectionLedger,
  evaluateStepAssemblyBodies,
  parsePcbEnclosureFitSpec,
  parsePcbStepManifest,
  recordPcbFitInspection,
  resolvePcbFitValidity,
  verifyPcbStepAssembly,
  type PcbEnclosureFitSpec,
  type PcbStepManifest,
} from '../src/assembly';

const REVISION_DIR = resolve(import.meta.dirname, 'fixtures/pcb-revision-diff');
const FIT_DIR = resolve(import.meta.dirname, 'fixtures/pcb-enclosure-fit');
const KICAD_DIR = resolve(import.meta.dirname, 'fixtures/kicad-step-reference');

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path, 'utf8'), 'utf8').digest('hex');
}

function loadFitSpec(file = 'enclosure-fit-nominal.fit.json'): PcbEnclosureFitSpec {
  return parsePcbEnclosureFitSpec(readFileSync(join(FIT_DIR, file), 'utf8'));
}

function loadManifest(dir: string, file: string): PcbStepManifest {
  return parsePcbStepManifest(readFileSync(join(dir, file), 'utf8'));
}

async function loadBcad(file = 'enclosure-ref-v1.bcad'): Promise<StudioDoc> {
  const bytes = new Uint8Array(readFileSync(join(FIT_DIR, file)));
  const working = await readStudioWorkingCopy(bytes);
  assert.ok(!('error' in working), `Expected readable .bcad ${file}: ${'error' in working ? working.error : ''}`);
  return working.doc;
}

function importStepDoc(dir: string, file: string, revLabel?: string): StudioDoc {
  const stepText = readFileSync(join(dir, file), 'utf8');
  const imported = importStudioStepAssembly(stepText, file);
  assert.ok(imported, `Expected STEP assembly import for ${file}`);
  return {
    ...imported.doc,
    instances: (imported.doc.instances ?? []).map(inst => ({
      ...inst,
      ...(revLabel ? { part: { id: inst.part?.id ?? inst.id, rev: revLabel } } : {}),
    })),
  };
}

function evaluateAssembly(doc: StudioDoc) {
  return evaluateStepAssemblyBodies(doc);
}

test('pcb-revision provenance hashes and Stage 1 v2 specimen verification are intact', () => {
  const prov = JSON.parse(readFileSync(join(REVISION_DIR, 'PROVENANCE.json'), 'utf8')) as {
    hashesSha256: Record<string, string>;
  };
  for (const [name, expected] of Object.entries(prov.hashesSha256)) {
    assert.equal(sha256File(join(REVISION_DIR, name)), expected, `SHA-256 mismatch for ${name}`);
  }

  const v2Doc = importStepDoc(REVISION_DIR, 'ref-board-v2.step', 'rev-2');
  const v2Manifest = loadManifest(REVISION_DIR, 'ref-board-v2.manifest.json');
  const report = verifyPcbStepAssembly(v2Doc, evaluateStepAssemblyBodies(v2Doc), v2Manifest);
  assert.equal(report.completenessStatus, 'verified', `Expected Rev 2 Stage 1 verified, got ${report.completenessStatus}`);
  assert.equal(report.summary.holesMatched, 4);
  assert.equal(report.summary.matched, 5);
  assert.equal(report.summary.missingStepModels, 0);
});

test('comparePcbRevisions detects moved hole (MH4), moved connector (J1), and height-changed component (U1) vs unchanged items', async () => {
  const docA = await loadBcad('enclosure-ref-v1.bcad');
  const candidateB = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');
  const manifestA = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
  const manifestB = loadManifest(REVISION_DIR, 'ref-board-v2.manifest.json');
  const fitSpec = loadFitSpec();

  const diff = comparePcbRevisions({
    currentDoc: docA,
    candidateDoc: candidateB,
    manifest: manifestA,
    candidateManifest: manifestB,
    fitSpec,
    currentRevision: '1.0',
    candidateRevision: '2.0',
  });

  assert.equal(diff.status, 'ready');
  assert.equal(diff.blocked, false);
  assert.equal(diff.canApply, true);
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.targetMode, 'nested-pcb-instance');
  assert.equal(diff.targetInstanceId, 'pcb_asm');
  assert.equal(diff.ambiguities.length, 0);
  assert.ok(diff.board?.originAligned, 'Expected aligned bottom-left [0,0,0] origin');
  assert.equal(diff.board?.outlineChanged, false);

  // Holes: MH4 moved (-2.5, -1.0) mm; MH1, MH2, MH3 unchanged
  assert.equal(diff.summary.holesMoved, 1);
  assert.equal(diff.summary.holesUnchanged, 3);
  const mh4 = diff.holes.find(h => h.id === 'MH4');
  assert.ok(mh4, 'Expected MH4 entry');
  assert.equal(mh4.kind, 'moved');
  assert.ok(Math.abs((mh4.deltaBoardMM?.[0] ?? 0) - (-2.5)) < 0.05);
  assert.ok(Math.abs((mh4.deltaBoardMM?.[1] ?? 0) - (-1.0)) < 0.05);
  assert.ok(Math.abs((mh4.offsetMM ?? 0) - Math.hypot(2.5, 1.0)) < 0.05);
  for (const id of ['MH1', 'MH2', 'MH3']) {
    assert.equal(diff.holes.find(h => h.id === id)?.kind, 'unchanged', `${id} must remain unchanged`);
  }

  // Components: J1 connector moved (+3.5, 0, 0), U1 height changed (+4.0 mm), K1/K2/U2 unchanged
  assert.equal(diff.summary.connectorsMoved, 1);
  assert.equal(diff.summary.componentsMoved, 1);
  assert.equal(diff.components.filter(c => !c.isConnector && c.kind === 'moved').length, 0);
  assert.equal(diff.summary.componentsHeightChanged, 1);
  assert.equal(diff.summary.componentsUnchanged, 3);

  const j1 = diff.components.find(c => c.refdes === 'J1');
  assert.ok(j1);
  assert.equal(j1.isConnector, true);
  assert.equal(j1.kind, 'moved');
  assert.ok(Math.abs((j1.deltaBoardMM?.[0] ?? 0) - 3.5) < 0.05);
  assert.ok(Math.abs((j1.deltaBoardMM?.[1] ?? 0)) < 0.05);

  const u1 = diff.components.find(c => c.refdes === 'U1');
  assert.ok(u1);
  assert.equal(u1.isConnector, false);
  assert.equal(u1.kind, 'height_changed');
  assert.ok(Math.abs((u1.heightDeltaMM ?? 0) - 4.0) < 0.05);

  for (const refdes of ['K1', 'K2', 'U2']) {
    assert.equal(diff.components.find(c => c.refdes === refdes)?.kind, 'unchanged', `${refdes} must be unchanged`);
  }

  // Standalone root STEP diff also works cleanly
  const rootA = importStepDoc(KICAD_DIR, 'ref-board-v1.step', '1.0');
  const rootDiff = comparePcbRevisions({
    currentDoc: rootA,
    candidateDoc: candidateB,
    manifest: manifestA,
    candidateManifest: manifestB,
  });
  assert.equal(rootDiff.targetMode, 'root-pcb-assembly');
  assert.equal(rootDiff.blocked, false);
  assert.equal(rootDiff.summary.holesMoved, 1);
  assert.equal(rootDiff.summary.connectorsMoved, 1);
  assert.equal(rootDiff.summary.componentsHeightChanged, 1);
});

test('ambiguity safety guard refuses origin mismatch, duplicate/unresolved identities, orientation flip, single-solid and multi-target without explicit resolution', async () => {
  const docA = await loadBcad('enclosure-ref-v1.bcad');
  const manifestA = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
  const fitSpec = loadFitSpec();

  // 1) Shifted board origin -> blocker + suggested offset, refuses auto-apply
  const shiftedDoc = importStepDoc(REVISION_DIR, 'ref-board-v2-origin-shifted.step', '2.0-shifted');
  const shiftedDiff = comparePcbRevisions({
    currentDoc: docA,
    candidateDoc: shiftedDoc,
    manifest: manifestA,
    fitSpec,
  });
  assert.equal(shiftedDiff.status, 'ambiguous');
  assert.equal(shiftedDiff.blocked, true);
  assert.equal(shiftedDiff.canApply, false);
  const originAmb = shiftedDiff.ambiguities.find(a => a.code === 'board_origin_mismatch');
  assert.ok(originAmb, 'Expected board_origin_mismatch blocker');
  assert.equal(originAmb.canResolveWithOriginOffset, true);
  assert.ok(Math.abs((originAmb.suggestedOffsetMM?.[0] ?? 0) - 25) < 0.05);
  assert.ok(Math.abs((originAmb.suggestedOffsetMM?.[1] ?? 0) - 17.5) < 0.05);
  assert.throws(
    () => applyPcbRevisionReplacement({ currentDoc: docA, candidateDoc: shiftedDoc, manifest: manifestA, fitSpec }),
    /refused/i,
  );

  // Explicit origin alignment offset unblocks cleanly and yields exact v2 diff
  const resolvedOriginDiff = comparePcbRevisions({
    currentDoc: docA,
    candidateDoc: shiftedDoc,
    manifest: manifestA,
    fitSpec,
    resolution: { originAlignmentOffsetMM: originAmb.suggestedOffsetMM },
  });
  assert.equal(resolvedOriginDiff.blocked, false);
  assert.equal(resolvedOriginDiff.canApply, true);
  assert.equal(resolvedOriginDiff.summary.holesMoved, 1);
  assert.equal(resolvedOriginDiff.summary.connectorsMoved, 1);
  assert.equal(resolvedOriginDiff.summary.componentsHeightChanged, 1);

  // 2) Duplicate + unresolved component identities -> refuses auto-apply until explicitly mapped
  const ambIdDoc = importStepDoc(REVISION_DIR, 'ref-board-v2-ambiguous-id.step', '2.0-ambig');
  const ambIdDiff = comparePcbRevisions({
    currentDoc: docA,
    candidateDoc: ambIdDoc,
    manifest: manifestA,
    fitSpec,
  });
  assert.equal(ambIdDiff.blocked, true);
  assert.equal(ambIdDiff.canApply, false);
  const dupAmb = ambIdDiff.ambiguities.find(a => a.code === 'component_identity_duplicate');
  const unresAmb = ambIdDiff.ambiguities.find(a => a.code === 'component_identity_unresolved');
  assert.ok(dupAmb && dupAmb.occurrencePaths && dupAmb.occurrencePaths.length === 2, 'Expected duplicate J1 paths');
  assert.ok(unresAmb && unresAmb.occurrencePaths && unresAmb.occurrencePaths.length >= 1, 'Expected unresolved XCAF path');
  assert.throws(
    () => applyPcbRevisionReplacement({ currentDoc: docA, candidateDoc: ambIdDoc, manifest: manifestA, fitSpec }),
    /refused/i,
  );

  // Explicit componentIdentityMap resolves both duplicate J1 occurrences + unresolved U2 path
  const resolvedIdMap: Record<string, string> = {};
  resolvedIdMap[dupAmb.occurrencePaths[0]] = 'J1';
  resolvedIdMap[dupAmb.occurrencePaths[1]] = 'J1_ALT';
  resolvedIdMap[unresAmb.occurrencePaths[0]] = 'U2';
  const unblockedId = comparePcbRevisions({
    currentDoc: docA,
    candidateDoc: ambIdDoc,
    manifest: manifestA,
    fitSpec,
    resolution: { componentIdentityMap: resolvedIdMap },
  });
  assert.equal(unblockedId.blocked, false, `Unexpected ambiguities: ${unblockedId.ambiguities.map(a => a.message).join('; ')}`);
  assert.equal(unblockedId.canApply, true);

  // 3) Flipped Z-polarity / inverted orientation -> refuses auto-apply
  const v2Doc = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');
  const flippedZDoc: StudioDoc = {
    ...v2Doc,
    instances: (v2Doc.instances ?? []).map(inst => ({
      ...inst,
      position: [inst.position[0], inst.position[1], inst.position[2] - 20],
    })),
  };
  const flippedDiff = comparePcbRevisions({
    currentDoc: docA,
    candidateDoc: flippedZDoc,
    manifest: manifestA,
    fitSpec,
  });
  assert.equal(flippedDiff.blocked, true);
  assert.ok(flippedDiff.ambiguities.some(a => a.code === 'board_orientation_mismatch'));

  // 4) Non-assembly / single-solid doc with missing board identity -> refused
  const nonPcbDoc: StudioDoc = emptyDoc();
  const missingBoardDiff = comparePcbRevisions({
    currentDoc: docA,
    candidateDoc: nonPcbDoc,
    manifest: manifestA,
    fitSpec,
  });
  assert.equal(missingBoardDiff.blocked, true);
  assert.ok(missingBoardDiff.ambiguities.some(a => a.code === 'board_identity_missing'));

  // 5) Dual PCB sub-assemblies in one document -> requires explicit targetInstanceId
  const pcbInst = docA.instances!.find(i => i.id === 'pcb_asm')!;
  const dualTargetDoc: StudioDoc = {
    ...docA,
    instances: [
      ...(docA.instances ?? []),
      {
        ...pcbInst,
        id: 'pcb_asm_2',
        position: [130, 38, 4],
      },
    ],
  };
  const dualDiff = comparePcbRevisions({
    currentDoc: dualTargetDoc,
    candidateDoc: v2Doc,
    manifest: manifestA,
    fitSpec,
  });
  assert.equal(dualDiff.blocked, true);
  const targetAmb = dualDiff.ambiguities.find(a => a.code === 'target_pcb_ambiguous');
  assert.ok(targetAmb);
  assert.deepEqual(targetAmb.candidateIds, ['pcb_asm', 'pcb_asm_2']);

  const targetResolvedDiff = comparePcbRevisions({
    currentDoc: dualTargetDoc,
    candidateDoc: v2Doc,
    manifest: manifestA,
    fitSpec,
    resolution: { targetInstanceId: 'pcb_asm' },
  });
  assert.equal(targetResolvedDiff.blocked, false);
  assert.equal(targetResolvedDiff.targetInstanceId, 'pcb_asm');
});

test('applyPcbRevisionReplacement invalidates stale fit ledger, preserves enclosure verbatim, re-inspects FAIL/PASS, and round-trips through .bcad', async () => {
  const docA = await loadBcad('enclosure-ref-v1.bcad');
  const manifestA = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
  const manifestB = loadManifest(REVISION_DIR, 'ref-board-v2.manifest.json');
  const fitSpec = loadFitSpec();

  // Stage 2 on Rev 1 -> ALIGNMENT AND CLEARANCE PASS and record into inspection ledger
  const evalA = evaluateAssembly(docA);
  const fitA = checkPcbEnclosureFit(docA, evalA, fitSpec, manifestA);
  assert.equal(fitA.fitStatus, 'pass');
  assert.equal(fitA.fitLabel, 'ALIGNMENT AND CLEARANCE PASS');

  let ledger = createPcbFitInspectionLedger();
  ledger = recordPcbFitInspection(ledger, docA, fitSpec, fitA, {
    manifest: manifestA,
    targetInstanceId: 'pcb_asm',
    revisionLabel: '1.0',
  });
  assert.equal(resolvePcbFitValidity(ledger, docA, fitSpec, { manifest: manifestA, targetInstanceId: 'pcb_asm' }).valid, true);

  // Explicit replacement: Rev 1 -> Rev 2 (clashing board)
  const candidateV2 = importStepDoc(REVISION_DIR, 'ref-board-v2.step', '2.0');
  const replaced = applyPcbRevisionReplacement({
    currentDoc: docA,
    candidateDoc: candidateV2,
    manifest: manifestA,
    candidateManifest: manifestB,
    fitSpec,
    currentRevision: '1.0',
    candidateRevision: '2.0',
    candidateSourceName: 'ref-board-v2.step',
  });

  // Read-only enclosure invariant: enc_base & enc_lid & pcb_asm outer transform untouched
  const encBaseA = docA.instances!.find(i => i.id === 'enc_base')!;
  const encLidA = docA.instances!.find(i => i.id === 'enc_lid')!;
  const pcbA = docA.instances!.find(i => i.id === 'pcb_asm')!;
  const encBaseB = replaced.doc.instances!.find(i => i.id === 'enc_base')!;
  const encLidB = replaced.doc.instances!.find(i => i.id === 'enc_lid')!;
  const pcbB = replaced.doc.instances!.find(i => i.id === 'pcb_asm')!;

  assert.equal(canonical(encBaseB), canonical(encBaseA), 'enc_base must remain completely unmodified');
  assert.equal(canonical(encLidB), canonical(encLidA), 'enc_lid must remain completely unmodified');
  assert.deepEqual(pcbB.position, pcbA.position);
  assert.deepEqual(pcbB.rotation, pcbA.rotation);
  assert.equal(pcbB.part?.rev, '2.0');
  assert.equal(pcbB.part?.source, 'ref-board-v2.step');
  assert.notEqual(replaced.previousBoardDigest, replaced.nextBoardDigest);

  // Stale-result safety: immediately after replacement BEFORE fresh Stage 2 re-check
  const staleStatus = resolvePcbFitValidity(ledger, replaced.doc, fitSpec, {
    manifest: manifestB,
    targetInstanceId: 'pcb_asm',
    currentRevision: '2.0',
  });
  assert.equal(staleStatus.valid, false);
  assert.equal(staleStatus.stale, true);
  if (staleStatus.stale) {
    assert.equal(staleStatus.previousFitLabel, 'ALIGNMENT AND CLEARANCE PASS');
    assert.match(staleStatus.reason, /invalidated/i);
  }

  // Fresh Stage 2 fit re-check on Rev 2 -> expected FIT FAIL
  const evalB = evaluateAssembly(replaced.doc);
  const fitB = checkPcbEnclosureFit(replaced.doc, evalB, fitSpec, manifestB);
  assert.equal(fitB.fitStatus, 'fail');
  assert.equal(fitB.fitLabel, 'FIT FAIL');
  assert.equal(fitB.summary.holesPass, 3);
  assert.equal(fitB.summary.holesExpected, 4);
  assert.equal(fitB.mountingHoles.find(h => h.id === 'MH4')?.status, 'fail');
  assert.equal(fitB.connectorPorts.find(p => p.connectorRefdes === 'J1')?.status, 'fail');
  assert.equal(fitB.lidClearance.status, 'fail');
  assert.ok((fitB.lidClearance.clearanceMM ?? Infinity) < -1.0, `Expected negative lid clearance, got ${fitB.lidClearance.clearanceMM}`);
  assert.ok(fitB.summary.clashes >= 1);
  assert.ok(fitB.assemblyPairs.some(p => p.status === 'overlap' && (p.overlapVolumeMM3 ?? 0) > 40));

  // Record Rev 2 inspection -> valid becomes true again
  ledger = recordPcbFitInspection(ledger, replaced.doc, fitSpec, fitB, {
    manifest: manifestB,
    targetInstanceId: 'pcb_asm',
    revisionLabel: '2.0',
  });
  assert.equal(resolvePcbFitValidity(ledger, replaced.doc, fitSpec, { manifest: manifestB, targetInstanceId: 'pcb_asm' }).valid, true);

  // .bcad save & reload round-trip persistence
  const savedBytes = encodeStudioFile(replaced.doc);
  const reloaded = await readStudioWorkingCopy(savedBytes);
  assert.ok(!('error' in reloaded), `Expected saved .bcad to decode cleanly`);
  assert.equal(
    computePcbBoardContentKey(reloaded.doc, { manifest: manifestB, fitSpec, targetInstanceId: 'pcb_asm' }),
    replaced.nextBoardDigest,
  );
  const evalReloaded = evaluateAssembly(reloaded.doc);
  const fitReloaded = checkPcbEnclosureFit(reloaded.doc, evalReloaded, fitSpec, manifestB);
  assert.equal(fitReloaded.fitLabel, 'FIT FAIL');
  assert.equal(fitReloaded.summary.holesPass, 3);

  // Passing geometry alone cannot establish which components should be present.
  const candidatePass = importStepDoc(REVISION_DIR, 'ref-board-v2-fit-pass.step', '2.1-pass');
  const replacedPass = applyPcbRevisionReplacement({
    currentDoc: docA,
    candidateDoc: candidatePass,
    manifest: manifestA,
    fitSpec,
    currentRevision: '1.0',
    candidateRevision: '2.1-pass',
  });
  assert.equal(
    resolvePcbFitValidity(ledger, replacedPass.doc, fitSpec, { manifest: manifestA, targetInstanceId: 'pcb_asm', currentRevision: '2.1-pass' }).stale,
    true,
  );
  const fitPass2 = checkPcbEnclosureFit(replacedPass.doc, evaluateAssembly(replacedPass.doc), fitSpec, manifestA);
  assert.equal(fitPass2.fitStatus, 'untested');
  assert.match(fitPass2.untestedReasons.join(' '), /completeness unknown/);
  assert.ok((fitPass2.lidClearance.clearanceMM ?? -Infinity) >= 2.15);
});

test('replacement pairs the population manifest with revision 2b across re-check and native Open', async () => {
  const currentDoc = await loadBcad();
  const candidateDoc = importStepDoc(REVISION_DIR, 'ref-board-v2-fit-pass.step');
  const fitSpec = loadFitSpec();
  const manifest = loadManifest(KICAD_DIR, 'ref-board-v1.manifest.json');
  const dnp = loadManifest(REVISION_DIR, 'ref-board-v2.manifest.json');
  const populated = {
    ...dnp,
    components: dnp.components.map(c => c.refdes === 'J2' ? { ...c, populated: true, dnp: false } : c),
  };
  const input = { currentDoc, candidateDoc, fitSpec, manifest, candidateRevision: '2b' };
  for (const incompatible of [
    manifest,
    { ...dnp, board: { ...dnp.board, productId: 'different-board' } },
    { ...dnp, specimen: { ...dnp.specimen, populationRevisions: ['3'] } },
  ]) {
    assert.equal(comparePcbRevisions({ ...input, candidateManifest: incompatible }).canApply, false);
    assert.throws(() => applyPcbRevisionReplacement({ ...input, candidateManifest: incompatible }));
  }

  let ledger = createPcbFitInspectionLedger();
  for (const candidateManifest of [dnp, populated, null]) {
    const applied = applyPcbRevisionReplacement({ ...input, candidateManifest });
    const opened = await readStudioWorkingCopy(encodeStudioFile(applied.doc));
    assert.ok(!('error' in opened));
    for (const doc of [applied.doc, opened.doc]) {
      const report = checkPcbEnclosureFit(doc, evaluateAssembly(doc), fitSpec, manifest);
      assert.equal(report.fitStatus, candidateManifest === dnp ? 'pass' : 'untested');
      assert.deepEqual(report.missingManifestComponents, candidateManifest === populated ? ['J2'] : []);
      assert.equal(report.summary.holesPass, 4);
      assert.equal(doc.pcbFitBinding?.revision, '2b');
      assert.deepEqual(doc.pcbFitBinding?.manifest, candidateManifest);
      if (candidateManifest === dnp) ledger = recordPcbFitInspection(ledger, doc, fitSpec, report);
      else assert.equal(resolvePcbFitValidity(ledger, doc, fitSpec).stale, true);
    }
  }
});
