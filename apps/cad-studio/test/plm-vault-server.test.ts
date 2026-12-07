import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { removeCloudDataDir, startCloudPlmServer } from '../server/cloudPlmServer';

test('PersistentPlmVaultStore exposes durable revision lifecycle, ECO gate blocking, Where-Used impact, ERP BOM CSV/JSON, and restart durability (#1796)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'barocss-plm-vault-test-'));
  let srv = await startCloudPlmServer({ dataDir, port: 0, requiredToken: 'plm-secret' });
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer plm-secret' };

  try {
    // 1. Seeded hardware assembly vault loads with BOM rollup
    const vRes = await fetch(`${srv.baseUrl}/plm/vault`, { headers: { Authorization: 'Bearer plm-secret' } });
    assert.equal(vRes.status, 200);
    const summary = (await vRes.json()) as {
      revisions: Array<{ partId: string; revision: string; state: string }>;
      rollupBom: { totalInstanceCount: number; totalCostUsd: number; totalMassG: number };
    };
    assert.equal(summary.revisions.length, 5);
    assert.ok(summary.rollupBom.totalMassG > 800);
    assert.ok(summary.rollupBom.totalCostUsd > 150);

    // 2. Attempting to overwrite immutable RELEASED revision returns 409 Conflict
    const overwriteRes = await fetch(`${srv.baseUrl}/plm/revisions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        partId: 'PRT-BRACKET-01',
        revision: 'A',
        name: 'Tampered Bracket',
        author: 'bob',
        unitMassG: 10,
      }),
    });
    assert.equal(overwriteRes.status, 409);

    // 3. Check in new WIP revision B of PRT-BRACKET-01
    const checkInRes = await fetch(`${srv.baseUrl}/plm/revisions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        partId: 'PRT-BRACKET-01',
        revision: 'B',
        name: 'Motor Mount Bracket Rev B',
        author: 'alice',
        parentRevision: 'A',
        unitMassG: 39.5,
        unitCostUsd: 13.4,
        processCategory: 'cnc',
        requiredApprovals: 1,
      }),
    });
    assert.equal(checkInRes.status, 201);

    // 4. Submit WIP -> IN_REVIEW
    const subRes = await fetch(`${srv.baseUrl}/plm/revisions/PRT-BRACKET-01/B/submit`, {
      method: 'POST',
      headers: { Authorization: 'Bearer plm-secret' },
    });
    assert.equal(subRes.status, 200);
    assert.equal(((await subRes.json()) as { state: string }).state, 'IN_REVIEW');

    // 5. ECO Release Gate blocks approval when DFM critical violations > 0 (422)
    const blockedRes = await fetch(`${srv.baseUrl}/plm/revisions/PRT-BRACKET-01/B/approve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        approver: 'lead-eng',
        gateChecks: { brepValid: true, dfmCriticalCount: 2, assemblyInterferenceCount: 0 },
      }),
    });
    assert.equal(blockedRes.status, 422);
    const blockedBody = (await blockedRes.json()) as { blockingReasons: string[] };
    assert.ok(blockedBody.blockingReasons.some(r => r.includes('DFM')));

    // 6. Execute formal ECO releasing Rev B and obsoleting Rev A with ERP CSV & JSON
    const ecoRes = await fetch(`${srv.baseUrl}/plm/eco`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ecoId: 'ECO-2026-042',
        targetPartId: 'PRT-BRACKET-01',
        fromRevision: 'A',
        toRevision: 'B',
        topAssemblyId: 'ASM-ROVER-100',
        topAssemblyRevision: 'A',
        gateChecks: {
          brepValid: true,
          dfmCriticalCount: 0,
          assemblyInterferenceCount: 0,
          approversSigned: ['lead-eng'],
          requiredApprovals: 1,
        },
      }),
    });
    assert.equal(ecoRes.status, 201);
    const ecoPkg = (await ecoRes.json()) as {
      ecoId: string;
      releasedTargetKey: string;
      obsoletedSourceKey: string;
      bomCsv: string;
      erpJson: string;
    };
    assert.equal(ecoPkg.releasedTargetKey, 'PRT-BRACKET-01@B');
    assert.equal(ecoPkg.obsoletedSourceKey, 'PRT-BRACKET-01@A');
    assert.ok(ecoPkg.bomCsv.includes('PartId,Revision,Name,Process'));
    assert.ok(ecoPkg.erpJson.includes('barocss.plm.bom.v1'));

    // 7. Where-Used query returns O(1) reverse-indexed parent assemblies
    const wuRes = await fetch(`${srv.baseUrl}/plm/where-used/PRT-BRACKET-01`, {
      headers: { Authorization: 'Bearer plm-secret' },
    });
    assert.equal(wuRes.status, 200);
    const wu = (await wuRes.json()) as { directParents: string[]; affectedTopAssemblies: string[] };
    assert.deepEqual(wu.directParents, ['SUB-DRIVE-200']);
    assert.deepEqual(wu.affectedTopAssemblies, ['ASM-ROVER-100']);

    // 8. ERP CSV BOM endpoint
    const csvRes = await fetch(`${srv.baseUrl}/plm/revisions/ASM-ROVER-100/A/bom?format=csv`, {
      headers: { Authorization: 'Bearer plm-secret' },
    });
    assert.equal(csvRes.status, 200);
    assert.ok((await csvRes.text()).includes('ASM-ROVER-100'));

    // 9. Restart server & verify ECO package + RELEASED Rev B + OBSOLETE Rev A survive on disk!
    await srv.close();
    srv = await startCloudPlmServer({ dataDir, port: 0, requiredToken: 'plm-secret' });
    const afterRes = await fetch(`${srv.baseUrl}/plm/vault`, { headers: { Authorization: 'Bearer plm-secret' } });
    const after = (await afterRes.json()) as {
      revisions: Array<{ partId: string; revision: string; state: string }>;
      ecoPackages: Array<{ ecoId: string }>;
    };
    assert.equal(after.ecoPackages.length, 1);
    assert.equal(after.ecoPackages[0].ecoId, 'ECO-2026-042');
    assert.equal(after.revisions.find(r => r.partId === 'PRT-BRACKET-01' && r.revision === 'A')?.state, 'OBSOLETE');
    assert.equal(after.revisions.find(r => r.partId === 'PRT-BRACKET-01' && r.revision === 'B')?.state, 'RELEASED');
  } finally {
    await srv.close();
    removeCloudDataDir(dataDir);
  }
});
