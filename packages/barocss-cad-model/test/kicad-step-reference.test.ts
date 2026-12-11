import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeStudioFile, readStudioWorkingCopy } from '../src/engine/container';
import { importStudioStepAssembly } from '../src/engine/stepAssembly';
import {
  evaluateAndVerifyPcbStepAssembly,
  hasImportedStepAssembly,
  parsePcbStepManifest,
} from '../src/io/pcbStepCheck';

const FIXTURE_DIR = resolve(import.meta.dirname, 'fixtures/kicad-step-reference');
const PROVENANCE = JSON.parse(readFileSync(join(FIXTURE_DIR, 'PROVENANCE.json'), 'utf8')) as {
  hashesSha256: Record<string, string>;
  byteLengths: Record<string, number>;
};

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const ROT_Z_90 = [0, -1, 0, 1, 0, 0, 0, 0, 1];

test('KiCad STEP reference specimen pins input/output SHA-256 hashes and passes independent Python Part 21 reader', () => {
  for (const [file, expectedHash] of Object.entries(PROVENANCE.hashesSha256)) {
    const text = readFileSync(join(FIXTURE_DIR, file), 'utf8');
    assert.equal(sha256(text), expectedHash, `SHA-256 mismatch for ${file}`);
    assert.equal(Buffer.byteLength(text, 'utf8'), PROVENANCE.byteLengths[file], `byte length mismatch for ${file}`);
  }

  const checker = resolve(import.meta.dirname, '../../barocss-cad/test/step-assembly-independent-check.py');
  const tmp = mkdtempSync(join(tmpdir(), 'kicad-step-ind-'));
  try {
    // 1. Nominal specimen independent check
    const nominalManifest = parsePcbStepManifest(readFileSync(join(FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));
    const totalNominalVol = nominalManifest.board.expectedVolumeMM3! +
      nominalManifest.components.filter(c => c.populated).reduce((s, c) => s + (c.expectedVolumeMM3 ?? 0), 0);
    const nomExpected = join(tmp, 'nominal-expected.json');
    writeFileSync(nomExpected, JSON.stringify({
      schema: 'AP214',
      rootId: 'barocss_kicad_ref_board_v1',
      tolerance: 1e-6,
      totalVolume: totalNominalVol,
      counts: {
        PRODUCT: 10,
        PRODUCT_DEFINITION: 10,
        MANIFOLD_SOLID_BREP: 5,
        NEXT_ASSEMBLY_USAGE_OCCURRENCE: 10,
        CONTEXT_DEPENDENT_SHAPE_REPRESENTATION: 10,
        ITEM_DEFINED_TRANSFORMATION: 10,
      },
      leaves: [
        { path: '1', productId: 'RefBoard_PCB', revision: '1', matrix: IDENTITY, offset: [0, 0, 0] },
        { path: '2/1', productId: 'USB_C_Receptacle', revision: '1', matrix: IDENTITY, offset: [25, 32, 1.6] },
        { path: '3/1', productId: 'Tall_Module_8x6x7p5', revision: '1', matrix: IDENTITY, offset: [22, 16, 1.6] },
        { path: '4/1', productId: 'Key_Asym_4x2x3', revision: '1', matrix: IDENTITY, offset: [12, 8, 1.6] },
        { path: '5/1', productId: 'Key_Asym_4x2x3', revision: '1', matrix: ROT_Z_90, offset: [39, 24, 1.6] },
        { path: '6/1', productId: 'Sensor_3x3x1p8', revision: '1', matrix: IDENTITY, offset: [14, 22, 1.6] },
      ],
    }), 'utf8');
    const pyNom = spawnSync('python3', ['-I', checker, join(FIXTURE_DIR, 'ref-board-v1.step'), nomExpected], { encoding: 'utf8' });
    assert.equal(pyNom.status, 0, `nominal independent check failed: ${pyNom.stderr}\n${pyNom.stdout}`);
    const nomRes = JSON.parse(pyNom.stdout);
    assert.equal(nomRes.status, 'PASS');
    assert.ok(nomRes.maxMatrixError <= 1e-9);
    assert.ok(nomRes.maxOffsetError <= 1e-9);

    // 2. Missing-model control independent check (U2 absent, 4 solid defs, 8 NAUOs)
    const missingExpected = join(tmp, 'missing-expected.json');
    const totalMissingVol = totalNominalVol - 16.2;
    writeFileSync(missingExpected, JSON.stringify({
      schema: 'AP214',
      rootId: 'barocss_kicad_ref_board_v1',
      tolerance: 1e-6,
      totalVolume: totalMissingVol,
      counts: {
        PRODUCT: 8,
        PRODUCT_DEFINITION: 8,
        MANIFOLD_SOLID_BREP: 4,
        NEXT_ASSEMBLY_USAGE_OCCURRENCE: 8,
        CONTEXT_DEPENDENT_SHAPE_REPRESENTATION: 8,
        ITEM_DEFINED_TRANSFORMATION: 8,
      },
      leaves: [
        { path: '1', productId: 'RefBoard_PCB', revision: '1', matrix: IDENTITY, offset: [0, 0, 0] },
        { path: '2/1', productId: 'USB_C_Receptacle', revision: '1', matrix: IDENTITY, offset: [25, 32, 1.6] },
        { path: '3/1', productId: 'Tall_Module_8x6x7p5', revision: '1', matrix: IDENTITY, offset: [22, 16, 1.6] },
        { path: '4/1', productId: 'Key_Asym_4x2x3', revision: '1', matrix: IDENTITY, offset: [12, 8, 1.6] },
        { path: '5/1', productId: 'Key_Asym_4x2x3', revision: '1', matrix: ROT_Z_90, offset: [39, 24, 1.6] },
      ],
    }), 'utf8');
    const pyMiss = spawnSync('python3', ['-I', checker, join(FIXTURE_DIR, 'ref-board-v1-missing-model.step'), missingExpected], { encoding: 'utf8' });
    assert.equal(pyMiss.status, 0, `missing-model independent check failed: ${pyMiss.stderr}\n${pyMiss.stdout}`);
    assert.equal(JSON.parse(pyMiss.stdout).status, 'PASS');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('nominal KiCad STEP specimen reports Unknown without manifest, verifies all geometry/holes/poses with manifest, and survives .bcad Save/Open', async () => {
  const stepText = readFileSync(join(FIXTURE_DIR, 'ref-board-v1.step'), 'utf8');
  const manifest = parsePcbStepManifest(readFileSync(join(FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));

  const imported = importStudioStepAssembly(stepText, 'ref-board-v1');
  assert.ok(imported !== null);
  assert.equal(hasImportedStepAssembly(imported.doc), true);

  // XCAF =>[0:1:1:1] occurrence name on the PCB resolves cleanly to RefBoard_PCB
  const names = (imported.doc.instances ?? []).map(i => i.name);
  assert.deepEqual(names, ['RefBoard_PCB', 'J1', 'U1', 'K1', 'K2', 'U2']);

  // K1 and K2 share the exact same underlying footprint & 3D model StudioDoc instance
  const k1 = imported.doc.instances!.find(i => i.name === 'K1')!;
  const k2 = imported.doc.instances!.find(i => i.name === 'K2')!;
  assert.equal(k1.doc, k2.doc);
  assert.equal(k1.doc.instances![0].doc, k2.doc.instances![0].doc);

  // Without manifest -> completeness must be 'unknown' (미확인), never inferred from STEP alone
  const withoutManifest = evaluateAndVerifyPcbStepAssembly(imported.doc, null);
  assert.equal(withoutManifest.completenessStatus, 'unknown');
  assert.equal(withoutManifest.completenessLabel, 'Unknown (미확인)');
  assert.equal(withoutManifest.manifestApplied, false);
  assert.ok(withoutManifest.unknownReasons.length >= 1);

  // With manifest -> all checks pass
  const verified = evaluateAndVerifyPcbStepAssembly(imported.doc, manifest);
  assert.equal(verified.completenessStatus, 'verified');
  assert.equal(verified.units, 'mm');
  assert.equal(verified.unitsOk, true);
  assert.equal(verified.boardCheck?.ok, true);
  assert.equal(verified.boardCheck?.identifiedName, 'RefBoard_PCB');
  assert.equal(verified.summary.holesMatched, 4);
  assert.equal(verified.summary.holesExpected, 4);
  assert.equal(verified.boardCheck?.flipDiagnostics.anyFlipDetected, false);
  assert.equal(verified.summary.populatedExpected, 5);
  assert.equal(verified.summary.matched, 5);
  assert.equal(verified.summary.missingStepModels, 0);
  assert.equal(verified.summary.dnpOmitted, 1);

  // Verify K1 (yaw 0°) and K2 (yaw 90°) exact world bounds & volumes
  const checkK1 = verified.components!.find(c => c.refdes === 'K1')!;
  const checkK2 = verified.components!.find(c => c.refdes === 'K2')!;
  const checkJ1 = verified.components!.find(c => c.refdes === 'J1')!;
  const checkU1 = verified.components!.find(c => c.refdes === 'U1')!;
  const checkJ2 = verified.components!.find(c => c.refdes === 'J2')!;
  assert.equal(checkK1.status, 'matched');
  assert.equal(checkK2.status, 'matched');
  assert.equal(checkJ1.status, 'matched');
  assert.equal(checkU1.status, 'matched');
  assert.equal(checkJ2.status, 'dnp_omitted');
  assert.equal(checkJ2.ok, true);
  assert.ok(Math.abs(checkK1.actualVolumeMM3! - 24) < 1e-3);
  assert.ok(Math.abs(checkK2.actualVolumeMM3! - 24) < 1e-3);
  assert.equal(verified.sharedDefinitionGroups!.length, 1);
  assert.equal(verified.sharedDefinitionGroups![0].definitionSharedInDoc, true);
  assert.equal(verified.sharedDefinitionGroups![0].distinctWorldBoundsVerified, true);

  // .bcad Save and Fresh Reopen verification
  const savedBytes = encodeStudioFile(imported.doc);
  const reopened = await readStudioWorkingCopy(savedBytes);
  assert.ok(!('error' in reopened), 'reopening saved .bcad must succeed');
  assert.equal(hasImportedStepAssembly(reopened.doc), true);

  const reopenedNoManifest = evaluateAndVerifyPcbStepAssembly(reopened.doc, null);
  assert.equal(reopenedNoManifest.completenessStatus, 'unknown');

  const reopenedVerified = evaluateAndVerifyPcbStepAssembly(reopened.doc, manifest);
  assert.equal(reopenedVerified.completenessStatus, 'verified');
  assert.equal(reopenedVerified.summary.holesMatched, 4);
  assert.equal(reopenedVerified.summary.matched, 5);
  assert.equal(reopenedVerified.summary.dnpOmitted, 1);
  assert.deepEqual(
    reopenedVerified.components!.map(c => [c.refdes, c.status, c.actualWorldBoundsMM]),
    verified.components!.map(c => [c.refdes, c.status, c.actualWorldBoundsMM]),
  );
});

test('missing-model control STEP distinguishes populated missing STEP model (U2) from intentionally unpopulated DNP (J2)', () => {
  const missingStepText = readFileSync(join(FIXTURE_DIR, 'ref-board-v1-missing-model.step'), 'utf8');
  const manifest = parsePcbStepManifest(readFileSync(join(FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));

  const imported = importStudioStepAssembly(missingStepText, 'ref-board-v1-missing-model');
  assert.ok(imported !== null);

  // Without manifest: still 'unknown' (STEP itself carries no missing-model record)
  const withoutManifest = evaluateAndVerifyPcbStepAssembly(imported.doc, null);
  assert.equal(withoutManifest.completenessStatus, 'unknown');

  // With manifest: U2 is flagged as missing_step_model while J2 is dnp_omitted (OK)
  const report = evaluateAndVerifyPcbStepAssembly(imported.doc, manifest);
  assert.equal(report.completenessStatus, 'incomplete');
  assert.equal(report.boardCheck?.ok, true);
  assert.equal(report.summary.holesMatched, 4);
  assert.equal(report.summary.matched, 4);
  assert.equal(report.summary.missingStepModels, 1);
  assert.equal(report.summary.dnpOmitted, 1);

  const u2 = report.components!.find(c => c.refdes === 'U2')!;
  assert.equal(u2.status, 'missing_step_model');
  assert.equal(u2.ok, false);
  assert.equal(u2.populated, true);
  assert.equal(u2.dnp, false);

  const j2 = report.components!.find(c => c.refdes === 'J2')!;
  assert.equal(j2.status, 'dnp_omitted');
  assert.equal(j2.ok, true);
  assert.equal(j2.populated, false);
  assert.equal(j2.dnp, true);
});

test('asymmetric mounting holes and top-side connector detect axis inversions, 180° rotation, side flip, and yaw mismatch', () => {
  const stepText = readFileSync(join(FIXTURE_DIR, 'ref-board-v1.step'), 'utf8');
  const manifest = parsePcbStepManifest(readFileSync(join(FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));
  const baseDoc = importStudioStepAssembly(stepText, 'ref-board-v1')!.doc;

  // 1. 180° XY rotation of the board flips asymmetric MH4 (43,28) -> (7,7)
  const rot180BoardDoc = {
    ...baseDoc,
    instances: baseDoc.instances!.map(i =>
      i.name === 'RefBoard_PCB' ? { ...i, position: [50, 35, 0] as [number, number, number], rotation: [0, 0, 180] as [number, number, number] } : i,
    ),
  };
  const rot180Report = evaluateAndVerifyPcbStepAssembly(rot180BoardDoc, manifest);
  assert.equal(rot180Report.completenessStatus, 'incomplete');
  assert.equal(rot180Report.boardCheck?.flipDiagnostics.rot180Detected, true);

  // 2. X-flip of the board (rotation [0, 180, 0], offset [50, 0, 1.6]) moves MH4 (43,28) -> (7,28)
  const xFlipBoardDoc = {
    ...baseDoc,
    instances: baseDoc.instances!.map(i =>
      i.name === 'RefBoard_PCB' ? { ...i, position: [50, 0, 1.6] as [number, number, number], rotation: [0, 180, 0] as [number, number, number] } : i,
    ),
  };
  const xFlipReport = evaluateAndVerifyPcbStepAssembly(xFlipBoardDoc, manifest);
  assert.equal(xFlipReport.completenessStatus, 'incomplete');
  assert.equal(xFlipReport.boardCheck?.flipDiagnostics.xFlipDetected, true);

  // 3. Z-flip of top-side USB connector J1 puts J1 on the underside (Z < 0)
  const zFlipUsbDoc = {
    ...baseDoc,
    instances: baseDoc.instances!.map(i =>
      i.name === 'J1' ? { ...i, position: [25, 32, 0] as [number, number, number], rotation: [180, 0, 0] as [number, number, number] } : i,
    ),
  };
  const zFlipReport = evaluateAndVerifyPcbStepAssembly(zFlipUsbDoc, manifest);
  assert.equal(zFlipReport.completenessStatus, 'incomplete');
  assert.equal(zFlipReport.boardCheck?.flipDiagnostics.zFlipDetected, true);
  assert.equal(zFlipReport.components!.find(c => c.refdes === 'J1')!.status, 'mismatch');

  // 4. Wrong yaw on K2 (0° instead of 90°) fails K2 world bounds
  const wrongYawK2Doc = {
    ...baseDoc,
    instances: baseDoc.instances!.map(i =>
      i.name === 'K2' ? { ...i, rotation: [0, 0, 0] as [number, number, number] } : i,
    ),
  };
  const wrongYawReport = evaluateAndVerifyPcbStepAssembly(wrongYawK2Doc, manifest);
  assert.equal(wrongYawReport.completenessStatus, 'incomplete');
  assert.equal(wrongYawReport.components!.find(c => c.refdes === 'K2')!.status, 'mismatch');

  // 5. Unexpectedly present DNP part J2 is rejected
  const j1 = baseDoc.instances!.find(i => i.name === 'J1')!;
  const withDnpPresent = {
    ...baseDoc,
    instances: [...baseDoc.instances!, { ...j1, id: 'dnp_j2', name: 'J2', position: [34, 10, 1.6] as [number, number, number] }],
  };
  const dnpPresentReport = evaluateAndVerifyPcbStepAssembly(withDnpPresent, manifest);
  assert.equal(dnpPresentReport.completenessStatus, 'incomplete');
  assert.equal(dnpPresentReport.components!.find(c => c.refdes === 'J2')!.status, 'dnp_unexpectedly_present');
});

test('manifest parser validates schema and rejects populated+dnp contradiction', () => {
  const raw = JSON.parse(readFileSync(join(FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));
  raw.components[0].dnp = true;
  assert.throws(() => parsePcbStepManifest(raw), /cannot be both populated and DNP/);
  assert.throws(() => parsePcbStepManifest('{bad json'), /not valid JSON/);
});
