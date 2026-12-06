import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGearboxEndPlateFixtureDoc,
  buildParallelGripperFixtureDoc,
  buildRoverChassisFixtureDoc,
} from '../src/app/agentBenchmarkFixtures';
import {
  inspectAgentBenchmarkDoc,
  matchBoltCircleCenters,
  runAgentBenchmarkQualificationSuite,
} from '../src/chat/agentBenchmarkQualification';

test('#792 Agent Benchmark qualification suite verifies R04 heights, R09 bolt-circle phase, R10 180 vs 165 mm, and serial/two-worker routes', async () => {
  const report = await runAgentBenchmarkQualificationSuite();
  for (const item of report.checks) {
    assert.equal(item.passed, true, `Failed ${item.id}: ${item.detail}`);
  }
  assert.equal(report.qualified, true);
  assert.equal(report.pinned.budgetUsd, 0);
  assert.equal(report.tokensUsed, 0);
  assert.equal(report.costUsd, 0);
  assert.equal(report.pinned.manifestDigest.length, 16);

  const roverClear = await inspectAgentBenchmarkDoc(buildRoverChassisFixtureDoc(180));
  assert.ok(roverClear.interference.includes('CLEAR'));
  assert.ok(roverClear.keyMetric.includes('10.0 mm'));

  const roverCollide = await inspectAgentBenchmarkDoc(buildRoverChassisFixtureDoc(165));
  assert.ok(roverCollide.interference.includes('5250 mm³'));

  const gripper = await inspectAgentBenchmarkDoc(buildParallelGripperFixtureDoc(50, 40));
  assert.ok(gripper.keyMetric.includes('50.0 mm') && gripper.keyMetric.includes('40.0 mm'));

  const plate = await inspectAgentBenchmarkDoc(buildGearboxEndPlateFixtureDoc(45));
  assert.ok(plate.interference.includes('4× Ø6.5'));

  const pcd = (deg: number) => Array.from({ length: 6 }, (_, i) => {
    const a = ((deg + i * 60) * Math.PI) / 180;
    return [60 * Math.cos(a), 60 * Math.sin(a)] as const;
  });
  assert.equal(matchBoltCircleCenters(pcd(60), pcd(0), 0.05).pass, true);
  assert.equal(matchBoltCircleCenters(pcd(30), pcd(0), 0.05).pass, false);
});
