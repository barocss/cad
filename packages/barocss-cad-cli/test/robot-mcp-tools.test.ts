import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  ROBOT_MCP_REFUSAL_CODES,
  ROBOT_MCP_REPORT_SCHEMA,
  ROBOT_MCP_TOOLS,
  ROBOT_MCP_TOOL_NAMES,
  handleRobotMcpTool,
} from '../src/robotMcpTools.ts';

test('ROBOT_MCP_TOOL_NAMES stay in parity with @barocss/cad-model chat/robot.ts ROBOT_TOOLS', () => {
  const robotChatPath = resolve(import.meta.dirname, '../../barocss-cad-model/src/chat/robot.ts');
  const robotChatSrc = readFileSync(robotChatPath, 'utf8');
  for (const name of ROBOT_MCP_TOOL_NAMES) {
    assert.ok(
      robotChatSrc.includes(`name: '${name}'`),
      `expected chat/robot.ts to define tool '${name}'`,
    );
  }
  assert.equal(ROBOT_MCP_TOOLS.length, ROBOT_MCP_TOOL_NAMES.length);
});

test('handleRobotMcpTool executes get_joints -> set_pose -> export_mjcf with SHA-256 export hashes', async () => {
  const deps = {
    async runRobotTool(name: string, args: Record<string, unknown>) {
      if (name === 'get_joints') {
        return {
          content: { base: 'base', joints: [{ key: 'base~arm', type: 'revolute' }], loops: [], problems: [] },
          changed: false,
          summary: '1 joints, 0 loops, 0 problems',
        };
      }
      if (name === 'set_pose') {
        return {
          content: { links: [{ link: 'arm', position: [0, 0, 10], rotation: [0, 0, 45] }], values: args.values },
          changed: false,
          summary: '1 links placed',
        };
      }
      if (name === 'export_mjcf') {
        return {
          content: {
            mjcf: '<mujoco model="arm"><worldbody/></mujoco>',
            files: [{ path: 'meshes/arm.stl', bytes: 128 }],
            notes: [],
            check: [],
          },
          changed: false,
          summary: 'MJCF: 1 bodies',
        };
      }
      return { error: 'unexpected' };
    },
  };

  const joints = await handleRobotMcpTool('get_joints', {}, deps);
  assert.equal(joints.ok, true);
  assert.equal(joints.schema, ROBOT_MCP_REPORT_SCHEMA);

  const pose = await handleRobotMcpTool('set_pose', { values: { 'base~arm': 45 } }, deps);
  assert.equal(pose.ok, true);
  assert.equal(pose.category, 'preview');
  assert.equal(pose.changed, false);

  const mjcf = await handleRobotMcpTool('export_mjcf', { name: 'arm' }, deps);
  assert.equal(mjcf.ok, true);
  assert.equal(mjcf.category, 'export');
  assert.ok(mjcf.exportHashes?.xmlSha256 && /^[a-f0-9]{64}$/.test(mjcf.exportHashes.xmlSha256));
  assert.equal(mjcf.exportHashes?.files.length, 1);
  assert.equal(mjcf.exportHashes?.files[0].path, 'meshes/arm.stl');
});

test('handleRobotMcpTool returns structured refusals for invalid inputs, unknown tools, and solver codes', async () => {
  const deps = {
    async runRobotTool(name: string) {
      if (name === 'export_urdf') {
        return { error: 'URDF refused: [CAM_UNSUPPORTED] cam follower requires leave_out' };
      }
      return { error: '[JOINT_LIMIT] base~arm exceeds upper limit' };
    },
  };

  const unknown = await handleRobotMcpTool('nonexistent_robot_tool', {}, deps);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.refusal.code, ROBOT_MCP_REFUSAL_CODES.UNKNOWN_TOOL);

  const badValues = await handleRobotMcpTool('set_pose', { values: { 'base~arm': Number.NaN } }, deps);
  assert.equal(badValues.ok, false);
  assert.equal(badValues.refusal.code, ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT);

  const missingMotion = await handleRobotMcpTool('check_path', {}, deps);
  assert.equal(missingMotion.ok, false);
  assert.equal(missingMotion.refusal.code, ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT);

  const camRefusal = await handleRobotMcpTool('export_urdf', { name: 'cam_rig' }, deps);
  assert.equal(camRefusal.ok, false);
  assert.equal(camRefusal.refusal.code, ROBOT_MCP_REFUSAL_CODES.CAM_UNSUPPORTED);

  const limitRefusal = await handleRobotMcpTool('set_pose', { values: { 'base~arm': 999 } }, deps);
  assert.equal(limitRefusal.ok, false);
  assert.equal(limitRefusal.refusal.code, ROBOT_MCP_REFUSAL_CODES.JOINT_LIMIT);
});
