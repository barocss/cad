import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getToolExposurePolicy,
  isToolExposedInProfile,
  listExposedPolicyTools,
  verifyCatalogPolicyAlignment,
} from '../src/mcpProfilePolicy.js';

const EXPECTED_OPTIMIZATION_TOOLS = [
  'optimize_goal_seek',
  'optimize_multivariate',
  'optimize_pareto_sweep',
] as const;

describe('mcpProfilePolicy (#4787)', () => {
  it('covers all optimization lifecycle tools across verification, agent, and full profiles', () => {
    for (const toolName of EXPECTED_OPTIMIZATION_TOOLS) {
      const policy = getToolExposurePolicy(toolName);
      assert.ok(policy, `missing policy for ${toolName}`);
      assert.equal(policy.domain, 'optimization');
      assert.equal(isToolExposedInProfile(toolName, 'core'), false);
      assert.equal(isToolExposedInProfile(toolName, 'verification'), true);
      assert.equal(isToolExposedInProfile(toolName, 'agent'), true);
      assert.equal(isToolExposedInProfile(toolName, 'full'), true);
      assert.equal(isToolExposedInProfile(toolName, 'local_isolated'), false);
    }
  });

  it('keeps core profile read-only and exposes write tools in modeling/agent/full', () => {
    const coreTools = listExposedPolicyTools('core');
    assert.ok(coreTools.length > 0);
    assert.ok(coreTools.every((t) => t.sideEffect === 'read_only'));
    assert.equal(isToolExposedInProfile('assembly_list_mates', 'core'), true);
    assert.equal(isToolExposedInProfile('assembly_add_mate', 'core'), false);
    assert.equal(isToolExposedInProfile('assembly_add_mate', 'modeling'), true);
    assert.equal(isToolExposedInProfile('robot_export_urdf', 'modeling'), false);
    assert.equal(isToolExposedInProfile('robot_export_urdf', 'agent'), true);
  });

  it('flags missing and unmapped optimization/assembly/robot tools during catalog alignment check', () => {
    const allPolicyNames = listExposedPolicyTools('full').map((t) => t.name);
    const aligned = verifyCatalogPolicyAlignment(allPolicyNames);
    assert.equal(aligned.aligned, true);
    assert.deepEqual(aligned.missingInCatalog, []);
    assert.deepEqual(aligned.unmappedPolicyCandidates, []);

    const drifted = verifyCatalogPolicyAlignment([...allPolicyNames.slice(1), 'robot_unmapped']);
    assert.equal(drifted.aligned, false);
    assert.equal(drifted.missingInCatalog.length, 1);
    assert.deepEqual(drifted.unmappedPolicyCandidates, ['robot_unmapped']);
  });
});
