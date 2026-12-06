import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMultiAgentAssemblyFixtureDoc,
  buildMultiAgentConflictFixtureDoc,
} from '../src/app/multiAgentDeliveryFixtures';
import {
  MULTI_AGENT_DELIVERY_PROFILES,
  applyPostOpenRiserEdit,
  exportAndVerifyAssemblyExchange,
  runInteractivePairApproval,
  runMultiAgentDeliveryQualificationSuite,
} from '../src/team/multiAgentDelivery';

test('#793 versioned multi-agent delivery across part, assembly, 1:1 SVG drawing, STEP AP214 exchange & PARTS_MEET conflict control', async () => {
  assert.equal(MULTI_AGENT_DELIVERY_PROFILES.length, 4);
  for (const profile of MULTI_AGENT_DELIVERY_PROFILES) {
    assert.equal(profile.providerCalls, 0);
    assert.equal(profile.providerCostUsd, 0);
    assert.equal(profile.requiresUserApproval, true);
  }

  const report = await runMultiAgentDeliveryQualificationSuite();
  for (const c of report.cases) {
    assert.equal(c.passed, true, `Failed #793 case ${c.id}: ${c.detail}`);
  }
  assert.equal(report.qualified, true);
  assert.equal(report.dependencies.distinctCategories, true);
  assert.equal(report.dependencies.cadFeatureDependencies.length, 2);
  assert.equal(report.dependencies.agentWorkDependencies.length, 1);
  assert.equal(report.exchange.frontViewEdgeCount, 8);
  assert.equal(report.exchange.stepOccurrenceCount, 2);
  assert.ok(Math.abs(report.exchange.stepTotalVolumeMm3 - 2736) < 1e-3);
});

test('#793 interactive Studio pair approval -> STEP AP214 & SVG -> post-open 8 mm driving edit & conflict fixture', async () => {
  const baseline = buildMultiAgentAssemblyFixtureDoc(5, 3, 45);
  const approved = await runInteractivePairApproval(baseline);
  assert.equal(approved.ok, true, approved.message);
  assert.ok(approved.doc);
  assert.ok(approved.exchange);
  assert.equal(approved.exchange.frontViewEdgeCount, 8);
  assert.equal(approved.exchange.stepOccurrenceCount, 2);
  assert.ok(Math.abs(approved.exchange.stepTotalVolumeMm3 - 2736) < 1e-3);

  const edited = await applyPostOpenRiserEdit(approved.doc, 8);
  assert.ok(Math.abs(edited.riserVolumeMm3 - 3136) < 1e-6);
  assert.ok(Math.abs(edited.gaugeVolumeMm3 - 384) < 1e-6);
  assert.equal(edited.riserReqStatus, 'fail');

  const afterExchange = exportAndVerifyAssemblyExchange(edited.doc);
  assert.equal(afterExchange.frontViewEdgeCount, 8);
  assert.ok(Math.abs(afterExchange.stepTotalVolumeMm3 - 3520) < 1e-3);

  const conflictDoc = buildMultiAgentConflictFixtureDoc();
  assert.equal(conflictDoc.instances?.length, 2);
});
