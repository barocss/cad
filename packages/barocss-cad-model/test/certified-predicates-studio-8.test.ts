import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCertifiedPredDemoDoc,
  qualifyStudioCertifiedPredDoc,
  readCertifiedPredDemoConfig,
  runStudioCertifiedPredPolicyAudit,
} from '../src/app/certifiedPredicatesQualification';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';

test('#8 Studio: twin-bore block, Shewchuk flange, D237 bracket, Refuse/Grow+Record audit & Save/Open round-trip', async () => {
  // 1. Twin-Bore Bearing Block
  const twinDoc = buildCertifiedPredDemoDoc({ scene: 'twin-bore-block', policyMode: 'grow-tolerance', gapMM: 1e-12 });
  const twinCfg = readCertifiedPredDemoConfig(twinDoc);
  assert.deepEqual(twinCfg, { scene: 'twin-bore-block', policyMode: 'grow-tolerance', gapMM: 1e-12 });
  const twinRead = qualifyStudioCertifiedPredDoc(twinDoc);
  assert.ok(twinRead);
  assert.equal(twinRead.qualified, true, `twin-bore-block must qualify: ${JSON.stringify(twinRead)}`);
  assert.equal(twinRead.strictValid, true);
  assert.ok(twinRead.faceCount >= 18, `expected complex twin-bore block with >=18 faces, got ${twinRead.faceCount}`);
  assert.ok(twinRead.measuredVolumeMM3 > 30000 && twinRead.measuredVolumeMM3 < 80000);
  assert.ok(twinRead.activeGapStatus.includes('count=0'));
  assert.ok(twinRead.multiplierInventoryCount >= 15);
  assert.ok(twinRead.ledgerCount >= 2);

  // 2. Tangent 0 & Negative -4e-15 (1-ULP) overlap gap checks
  const tanRead = qualifyStudioCertifiedPredDoc(buildCertifiedPredDemoDoc({ scene: 'twin-bore-block', gapMM: 0 }));
  assert.ok(tanRead?.activeGapStatus.includes('count=1 (shewchuk-expansion)'));
  const negRead = qualifyStudioCertifiedPredDoc(buildCertifiedPredDemoDoc({ scene: 'twin-bore-block', gapMM: -4e-15 }));
  assert.ok(negRead?.activeGapStatus.includes('count=2 (shewchuk-expansion)'));

  // 3. Shewchuk Perturbed Flange
  const flangeDoc = buildCertifiedPredDemoDoc({ scene: 'shewchuk-flange', policyMode: 'refuse', gapMM: 0 });
  const flangeRead = qualifyStudioCertifiedPredDoc(flangeDoc);
  assert.ok(flangeRead?.qualified);
  assert.equal(flangeRead?.strictValid, true);
  assert.equal(flangeRead?.ledgerCount, 0); // refuse mode does not populate growth ledger

  // 4. D237/D261 Triple-Point Bracket
  const bracketDoc = buildCertifiedPredDemoDoc({ scene: 'tolerance-triple-bracket', policyMode: 'grow-tolerance' });
  const bracketRead = qualifyStudioCertifiedPredDoc(bracketDoc);
  assert.ok(bracketRead?.qualified);
  assert.equal(bracketRead?.strictValid, true);

  // 5. Non-mutating Refuse + Grow+Record + B-Rep reason gate audit
  const audit = runStudioCertifiedPredPolicyAudit(twinDoc);
  assert.equal(audit.refuseBlocked, true);
  assert.equal(audit.refuseCode, 'TOLERANCE_GROWTH_REFUSED');
  assert.equal(audit.growDividedRegions, 2);
  assert.ok(audit.growRecordedCount >= 2);
  assert.equal(audit.brepReasonEnforced, true);
  assert.equal(audit.docIntact, true);

  // 6. Save / Open round-trip preserves certified predicate config & 3D solid
  const bytes = encodeStudioFile(twinDoc);
  const opened = await readStudioFile(bytes);
  assert.ok('doc' in opened, `round-trip failed: ${JSON.stringify(opened)}`);
  const rtRead = qualifyStudioCertifiedPredDoc(opened.doc);
  assert.ok(rtRead?.qualified);
  assert.ok(Math.abs((rtRead?.measuredVolumeMM3 ?? 0) - twinRead.measuredVolumeMM3) < 1e-6);
});
