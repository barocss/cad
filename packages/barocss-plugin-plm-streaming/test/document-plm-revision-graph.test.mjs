import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PlmVault,
  evaluateEcoReleaseGate,
  exportBomToCsv,
  exportBomToErpJson,
  runPlm500PartEcoBenchmark,
} from '../src/index.ts';

test('#1588 PlmVault enforces immutable RELEASED revisions, content hashes & cyclic BOM protection', () => {
  const vault = new PlmVault();
  const rA = vault.addRevision({
    partId: 'SHAFT_X',
    revision: 'A',
    name: 'Drive Shaft',
    unitMassG: 500,
    unitCostUsd: 24.5,
    processCategory: 'cnc',
    children: [],
    requiredApprovals: 1,
  });
  assert.match(rA.contentHash ?? '', /^plm-[0-9a-f]{16}$/);
  vault.submitForReview('SHAFT_X', 'A');
  const released = vault.approve('SHAFT_X', 'A', 'chief-eng');
  assert.equal(released.state, 'RELEASED');

  // Immutability guard: overwriting a RELEASED revision must throw
  assert.throws(() => {
    vault.addRevision({
      partId: 'SHAFT_X',
      revision: 'A',
      name: 'Tampered Shaft',
      unitMassG: 400,
      children: [],
      requiredApprovals: 1,
    });
  }, /Immutable RELEASED revision/);

  // Cyclic BOM detection
  vault.addRevision({ partId: 'CYC_A', revision: 'A', name: 'A', unitMassG: 10, children: [{ partId: 'CYC_B', revision: 'A', qty: 1 }], requiredApprovals: 1 });
  vault.addRevision({ partId: 'CYC_B', revision: 'A', name: 'B', unitMassG: 10, children: [{ partId: 'CYC_A', revision: 'A', qty: 1 }], requiredApprovals: 1 });
  assert.throws(() => vault.computeIndentedBom('CYC_A', 'A'), /Cyclic BOM/);
});

test('#1588 ECO Release Gate enforces checkBrep, zero DFM criticals, zero clashes & required approvals', () => {
  const blocked = evaluateEcoReleaseGate({
    brepValid: false,
    dfmCriticalCount: 2,
    assemblyInterferenceCount: 1,
    approversSigned: ['eng1'],
    requiredApprovals: 2,
  });
  assert.equal(blocked.passed, false);
  assert.equal(blocked.blockingReasons.length, 4);

  const passed = evaluateEcoReleaseGate({
    brepValid: true,
    dfmCriticalCount: 0,
    assemblyInterferenceCount: 0,
    approversSigned: ['eng1', 'qa1'],
    requiredApprovals: 2,
  });
  assert.equal(passed.passed, true);
  assert.equal(passed.blockingReasons.length, 0);
});

test('#1588 500+ Part 4-Level EV Powertrain PLM benchmark executes Where-Used in < 100 ms & builds ECO Release Package', () => {
  const bench = runPlm500PartEcoBenchmark();
  assert.ok(bench.totalUniqueParts >= 500, `expected >= 500 unique parts, got ${bench.totalUniqueParts}`);
  assert.equal(bench.totalAssemblyLevels, 4);
  assert.ok(bench.whereUsedQueryMs < 100, `expected Where-Used < 100 ms, got ${bench.whereUsedQueryMs} ms`);
  assert.equal(bench.blockedGateAttempt.passed, false);
  assert.equal(bench.releasePackage.gateVerdict.passed, true);
  assert.equal(bench.meetsAllCriteria, true);

  // Verify blast radius climbs cleanly through all 3 parent levels up to EV_EDU_TOP_ASSY
  assert.deepEqual(bench.impact.whereUsed.directParents, ['SUB_INPUT_SHAFT_TRAIN']);
  assert.deepEqual(bench.impact.whereUsed.affectedTopAssemblies, ['EV_EDU_TOP_ASSY']);
  assert.ok(bench.impact.whereUsed.affectedDrawingIds.length >= 4);
  assert.ok(bench.impact.whereUsed.affectedMateIds.length >= 4);
  assert.ok(bench.impact.whereUsed.affectedSimIds.length >= 3);
  assert.equal(bench.impact.deltaAssemblyMassG, 38);
  assert.equal(bench.impact.deltaAssemblyCostUsd, 4.2);

  // Verify multi-discipline BOM rollup (sheet metal area, harness length, cost breakdown) & ERP exports
  assert.ok(bench.ebomsBefore.totalSheetAreaMM2 > 0);
  assert.ok(bench.ebomsBefore.totalHarnessLengthMM > 0);
  assert.ok(bench.ebomsBefore.totalCostUsd > 1000);

  const csv = exportBomToCsv(bench.ebomsBefore);
  assert.match(csv, /^PartId,Revision,Name,Process,TotalQty/);
  const erp = JSON.parse(exportBomToErpJson(bench.ebomsBefore));
  assert.equal(erp.schema, 'barocss.plm.bom.v1');
  assert.equal(erp.root.partId, 'EV_EDU_TOP_ASSY');
});

test('#1588 PlmVault computes multi-level BOM rollups, Where-Used ECO impact, and approval workflow', () => {
  const vault = new PlmVault();
  vault.addRevision({ partId: 'M3_BOLT', revision: 'A', name: 'M3x10 Screw', unitMassG: 1.5, children: [], requiredApprovals: 1 });
  vault.addRevision({
    partId: 'BRACKET_SUB', revision: 'A', name: 'Bracket Subassembly', unitMassG: 20,
    children: [{ partId: 'M3_BOLT', revision: 'A', qty: 4 }], requiredApprovals: 1,
  });
  vault.addRevision({
    partId: 'ROBOT_ARM', revision: 'A', name: 'Robot Arm Top', unitMassG: 100,
    children: [{ partId: 'BRACKET_SUB', revision: 'A', qty: 2 }], requiredApprovals: 2,
  });

  const bom = vault.computeIndentedBom('ROBOT_ARM', 'A');
  assert.equal(bom.totalMassG, 152);
  assert.equal(bom.lines.find(l => l.partId === 'M3_BOLT')?.extendedQty, 8);

  const impact = vault.whereUsedImpact('M3_BOLT');
  assert.deepEqual(impact.directParents, ['BRACKET_SUB']);
  assert.deepEqual(impact.affectedTopAssemblies, ['ROBOT_ARM']);

  vault.submitForReview('ROBOT_ARM', 'A');
  assert.equal(vault.approve('ROBOT_ARM', 'A', 'lead-eng').state, 'IN_REVIEW');
  assert.equal(vault.approve('ROBOT_ARM', 'A', 'qa-mgr').state, 'RELEASED');
});

test('#5176 releaseEcoPackage exports newly RELEASED target revision in ERP JSON/CSV and whereUsedImpact excludes OBSOLETE parent edges', () => {
  const vault = new PlmVault();
  vault.addRevision({ partId: 'bolt', revision: 'A', name: 'Steel Bolt', unitMassG: 50, unitCostUsd: 2, requiredApprovals: 1, state: 'RELEASED', children: [] });
  vault.addRevision({ partId: 'bolt', revision: 'B', parentRevision: 'A', name: 'Ti Bolt', unitMassG: 28, unitCostUsd: 9, requiredApprovals: 1, state: 'IN_REVIEW', children: [] });
  vault.addRevision({ partId: 'topAsm', revision: 'A', name: 'Top', unitMassG: 200, unitCostUsd: 30, requiredApprovals: 1, state: 'RELEASED', children: [{ partId: 'bolt', revision: 'A', qty: 4 }] });

  const impact = vault.analyzeEcoImpact('ECO-101', 'bolt', 'A', 'B', 'topAsm', 'A');
  const pkg = vault.releaseEcoPackage(impact, {
    brepValid: true,
    dfmCriticalCount: 0,
    assemblyInterferenceCount: 0,
    approversSigned: ['lead-eng'],
    requiredApprovals: 1,
  });
  const erp = JSON.parse(pkg.erpJson);
  assert.deepEqual(
    erp.items.map((i) => `${i.partId}@${i.revision}`).sort(),
    ['bolt@B', 'topAsm@A'],
  );
  assert.equal(erp.summary.totalMassKg, 0.312);
  assert.equal(erp.summary.totalCostUsd, 66);
  assert.match(pkg.bomCsv, /^bolt,B,/m);
  assert.doesNotMatch(pkg.bomCsv, /^bolt,A,/m);

  // Stale OBSOLETE parent edges must not appear in default whereUsedImpact or leak newer revision drawings
  vault.addRevision({ partId: 'legacyPin', revision: 'A', name: 'Pin', unitMassG: 5, requiredApprovals: 0, state: 'RELEASED', children: [] });
  vault.addRevision({ partId: 'subAsm', revision: 'A', name: 'Sub A', unitMassG: 20, requiredApprovals: 0, state: 'OBSOLETE', linkedDrawingIds: ['DRW-A'], children: [{ partId: 'legacyPin', revision: 'A', qty: 2 }] });
  vault.addRevision({ partId: 'subAsm', revision: 'B', name: 'Sub B', unitMassG: 25, requiredApprovals: 0, state: 'RELEASED', linkedDrawingIds: ['DRW-B-NEW'], children: [] });

  const activeImpact = vault.whereUsedImpact('legacyPin');
  assert.deepEqual(activeImpact.directParents, []);
  assert.deepEqual(activeImpact.allImpactedParts, []);
  assert.deepEqual(activeImpact.affectedDrawingIds, []);

  // Explicitly including obsolete revisions still attaches only DRW-A (never DRW-B-NEW)
  const histImpact = vault.whereUsedImpact('legacyPin', { includeObsolete: true });
  assert.deepEqual(histImpact.directParents, ['subAsm']);
  assert.deepEqual(histImpact.affectedDrawingIds, ['DRW-A']);
});
