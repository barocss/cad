import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rectanglePart } from '@barocss/cad-model/engine/doc';
import { partBreps } from '@barocss/cad-model/engine/evaluate';
import { createBrepAssemblyRobotToolDeps } from '../src/assemblyRobotEvaluator.ts';
import {
  ASSEMBLY_EXPORT_FORMATS,
  ASSEMBLY_MATE_KINDS,
  ASSEMBLY_ROBOT_CLI_TO_MCP,
  ASSEMBLY_ROBOT_LIFECYCLE_TOOLS,
  ASSEMBLY_ROBOT_REFUSAL_CODES,
  createEmptyAssemblyRobotState,
  executeAssemblyRobotCli,
  handleAssemblyRobotTool,
  resolveOccurrenceSlashPath,
} from '../src/assemblyRobotLifecycle.ts';

function isValidRefusal(refusal: unknown): boolean {
  if (!refusal || typeof refusal !== 'object') return false;
  const r = refusal as Record<string, unknown>;
  const validCodes = new Set<string>(Object.values(ASSEMBLY_ROBOT_REFUSAL_CODES));
  return typeof r.code === 'string' && validCodes.has(r.code) && typeof r.message === 'string' && r.message.length > 0;
}

describe('assemblyRobotLifecycle (#4412 ASM-09)', () => {
  it('exposes 1:1 MCP tool and CLI subcommand parity plus all 16 mate kinds and 5 export formats', () => {
    assert.equal(ASSEMBLY_MATE_KINDS.length, 16);
    assert.deepEqual([...ASSEMBLY_EXPORT_FORMATS], ['step-ap242', 'urdf', 'mjcf', 'sdf', 'usd']);
    assert.equal(Object.keys(ASSEMBLY_ROBOT_CLI_TO_MCP).length, ASSEMBLY_ROBOT_LIFECYCLE_TOOLS.length);
    for (const tool of ASSEMBLY_ROBOT_LIFECYCLE_TOOLS) {
      assert.equal(ASSEMBLY_ROBOT_CLI_TO_MCP[tool.cliSubcommand], tool.name);
    }
  });

  it('completes a headless 4-part mechanism E2E flow with hierarchical slash paths, BOM, interference, STEP+URDF export', () => {
    const state = createEmptyAssemblyRobotState();

    // 1. Create 4 occurrences including nested slash paths
    assert.equal(handleAssemblyRobotTool('assembly_create_occurrence', { path: 'Base:1', partId: 'base', grounded: true }, state).ok, true);
    assert.equal(handleAssemblyRobotTool('assembly_create_occurrence', { path: 'Arm:1', partId: 'link', dof: 1 }, state).ok, true);
    assert.equal(handleAssemblyRobotTool('assembly_create_occurrence', { path: 'Arm:1/Pin:1', partId: 'pin', dof: 1 }, state).ok, true);
    assert.equal(handleAssemblyRobotTool('assembly_create_occurrence', { path: 'Arm:1/Gripper:1', partId: 'link', dof: 2 }, state).ok, true);

    const resolvedPin = resolveOccurrenceSlashPath(state, 'Arm:1/Pin:1');
    assert.equal(resolvedPin.ok, true);

    // Query filters: summary and dof_free_only
    const filtered = handleAssemblyRobotTool('assembly_list', { summary: true, dof_free_only: true }, state);
    assert.equal(filtered.ok, true);
    if (filtered.ok) {
      assert.equal(filtered.data.count, 3);
      const first = (filtered.data.occurrences as Array<Record<string, unknown>>)[0];
      assert.equal('grounded' in first, false);
    }

    // 2. Add mate/joint and drive it
    assert.equal(
      handleAssemblyRobotTool('assembly_add_mate', { id: 'j1', kind: 'revolute', fromPath: 'Base:1', toPath: 'Arm:1', min: -90, max: 90, value: 0 }, state).ok,
      true,
    );
    assert.equal(handleAssemblyRobotTool('assembly_set_joint', { jointId: 'j1', value: 45 }, state).ok, true);

    // 3. Interference check with bound real B-Rep evaluator & BOM
    const boxBrep = (w: number, d: number, h: number) => partBreps(rectanglePart(w, d, h))[0]!.brep;
    const deps = createBrepAssemblyRobotToolDeps({
      partBreps: {
        base: boxBrep(20, 20, 10),
        link: boxBrep(30, 8, 8),
        pin: boxBrep(4, 4, 12),
      },
    });
    state.occurrences[1] = { ...state.occurrences[1], position: [40, 0, 0] };
    state.occurrences[2] = { ...state.occurrences[2], position: [90, 0, 0] };
    state.occurrences[3] = { ...state.occurrences[3], position: [140, 0, 0] };

    const interference = handleAssemblyRobotTool('assembly_check_interference', { minClearanceMm: 0.5 }, state, deps);
    assert.equal(interference.ok, true);
    if (interference.ok) {
      assert.equal(interference.data.status, 'PASS');
      assert.deepEqual(interference.data.interferences, []);
      assert.deepEqual(interference.data.unchecked, []);
    }

    const bom = handleAssemblyRobotTool('assembly_bom', {}, state, deps);
    assert.equal(bom.ok, true);
    if (bom.ok) {
      assert.equal(bom.data.totalInstances, 4);
      const rows = bom.data.rows as Array<{ partId: string; quantity: number }>;
      assert.deepEqual(rows, [
        { partId: 'base', quantity: 1 },
        { partId: 'link', quantity: 2 },
        { partId: 'pin', quantity: 1 },
      ]);
    }

    // 4. Export STEP AP242 (real ISO-10303-21 payload) and URDF
    const stepExp = executeAssemblyRobotCli('assembly export', { format: 'step-ap242' }, state, deps);
    const urdfExp = executeAssemblyRobotCli('assembly export', { format: 'urdf' }, state, deps);
    assert.equal(stepExp.ok, true);
    if (stepExp.ok) {
      assert.match(String(stepExp.data.payload), /ISO-10303-21;/);
    }
    assert.equal(urdfExp.ok, true);
  });

  it('returns standardized CliRefusal codes for all failure paths with zero free-string errors', () => {
    const state = createEmptyAssemblyRobotState();
    const cases = [
      handleAssemblyRobotTool('nonexistent_tool', {}, state),
      executeAssemblyRobotCli('assembly nope', {}, state),
      handleAssemblyRobotTool('assembly_create_occurrence', { path: '../bad', partId: 'p' }, state),
      handleAssemblyRobotTool('assembly_add_mate', { id: 'm1', kind: 'invalid_kind', fromPath: 'A:1', toPath: 'B:1' }, state),
      handleAssemblyRobotTool('assembly_set_joint', { jointId: 'missing', value: 10 }, state),
      handleAssemblyRobotTool('assembly_check_interference', { minClearanceMm: 0 }, state),
      handleAssemblyRobotTool('assembly_joint_reach', { target: [10, 0, 0] }, state),
      handleAssemblyRobotTool('assembly_export', { format: 'obj' }, state),
    ];

    for (const outcome of cases) {
      assert.equal(outcome.ok, false);
      if (!outcome.ok) {
        assert.equal(isValidRefusal(outcome.refusal), true);
      }
    }
  });
});
