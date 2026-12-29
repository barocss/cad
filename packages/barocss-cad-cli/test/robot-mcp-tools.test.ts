import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { ROBOT_TOOLS, ROBOT_TOOL_NAMES } from '@barocss/cad-model/chat/robot';
import {
  getMcpToolRiskTier,
  getToolExposurePolicy,
  isToolExposedInProfile,
  verifyCatalogPolicyAlignment,
} from '../src/mcpProfilePolicy.ts';
import {
  CORE_MCP_TOOL_NAMES,
  STRUCTURED_MCP_TOOLS,
  buildCommandsSchemas,
  createMcpDispatcher,
  runCli,
} from '../src/index.ts';
import {
  ROBOT_MCP_REFUSAL_CODES,
  ROBOT_MCP_REPORT_SCHEMA,
  ROBOT_MCP_TOOLS,
  ROBOT_MCP_TOOL_NAMES,
  handleRobotMcpTool,
  validateRobotInputSafety,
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

test('structured MCP and CLI expose robot_sequence_declare & robot_sequence_verify with profile gating (#4910)', async () => {
  // 10-tool core budget remains untouched; both sequence tools are full-profile only
  assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
  for (const name of ['robot_sequence_declare', 'robot_sequence_verify']) {
    assert.equal(CORE_MCP_TOOL_NAMES.has(name), false);
    assert.ok(STRUCTURED_MCP_TOOLS.some(t => t.name === name), `missing ${name} in STRUCTURED_MCP_TOOLS`);
    assert.ok(buildCommandsSchemas().mcpStructuredTools.some(t => t.name === name), `missing ${name} in commands --schemas`);
  }

  // Core profile blocks direct calls
  const coreMcp = await createMcpDispatcher({ toolExposure: 'core' });
  try {
    const blocked = await coreMcp.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'robot_sequence_declare', arguments: { sequence: { version: 1, id: 's', steps: [] } } },
    });
    const res = blocked?.result as { isError: boolean; structuredContent: { refusal?: { code?: string } } };
    assert.equal(res.isError, true);
    assert.equal(res.structuredContent.refusal?.code, 'PROFILE_RESTRICTED');
  } finally {
    coreMcp.dispose();
  }

  const workcell = {
    robots: [
      { id: 'robot_a', tool: 'gripper_a', initialPose: { position: [0, 0, 80] }, box: { size: [14, 14, 14] } },
      { id: 'robot_b', tool: 'clamp_b', initialPose: { position: [140, 20, 40] }, box: { size: [14, 14, 14] } },
    ],
    parts: [
      { id: 'block', initialPose: { position: [0, 0, 20] }, massKg: 0.4, box: { size: [20, 20, 20] } },
    ],
  };
  const validSequence = {
    version: 1,
    id: 'dual-arm-handoff',
    robots: ['robot_a', 'robot_b'],
    steps: [
      {
        id: 'pick',
        robot: 'robot_a',
        targetPose: { position: [0, 0, 40] },
        graspEvents: [{ action: 'attach', part: 'block', gripForceN: 40, frictionCoeff: 0.35, minSafetyMargin: 2.0 }],
      },
      {
        id: 'carry',
        robot: 'robot_a',
        dependsOn: ['pick'],
        targetPose: { position: [80, 0, 60] },
        sync: { emitSignals: ['ready_handoff'] },
      },
      {
        id: 'clamp',
        robot: 'robot_b',
        dependsOn: ['carry'],
        sync: { waitForSignals: ['ready_handoff'] },
        targetPose: { position: [80, 20, 40] },
        graspEvents: [{ action: 'attach', part: 'block', gripForceN: 45, frictionCoeff: 0.35, minSafetyMargin: 2.0 }],
      },
      {
        id: 'release_a',
        robot: 'robot_a',
        dependsOn: ['clamp'],
        targetPose: { position: [80, 0, 60] },
        graspEvents: [{ action: 'detach', part: 'block' }],
      },
    ],
  };

  // Full profile E2E: declare -> verify PASS -> verify misaligned FAIL -> refuse out-of-order prerequisite
  const dir = mkdtempSync(join(tmpdir(), 'barocss-coop-seq-4910-'));
  const docPath = join(dir, 'workcell.bcad');
  const seqPath = join(dir, 'seq.json');
  const workcellPath = join(dir, 'workcell.json');
  const reportPath = join(dir, 'report.json');
  const mcp = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full', paramCheck: 'strict' });
  const call = async (id: number, name: string, args: Record<string, unknown>) => {
    const resp = await mcp.handleMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    assert.ok(resp && resp.result);
    return resp.result as { isError: boolean; structuredContent: Record<string, unknown> };
  };

  try {
    assert.equal((await call(1, 'doc_create', { path: docPath })).isError, false);
    const rev0 = mcp.getSessionState().revision;

    // Out-of-order prerequisite refused atomically with zero doc mutation
    const badDeclare = await call(2, 'robot_sequence_declare', {
      expectedRevision: rev0,
      sequence: {
        version: 1,
        id: 'bad-order',
        steps: [
          { id: 's2', robot: 'robot_b', dependsOn: ['s1'], targetPose: { position: [80, 0, 20] } },
          { id: 's1', robot: 'robot_a', targetPose: { position: [0, 0, 40] } },
        ],
      },
    });
    assert.equal(badDeclare.isError, true);
    assert.equal((badDeclare.structuredContent.refusal as { code?: string }).code, 'COOP_PREREQUISITE_ORDER_VIOLATION');
    assert.equal(mcp.getSessionState().revision, rev0);

    // Valid declare commits cleanly
    const declared = await call(3, 'robot_sequence_declare', { sequence: validSequence, expectedRevision: rev0 });
    assert.equal(declared.isError, false, JSON.stringify(declared.structuredContent));
    assert.equal(declared.structuredContent.sequenceId, 'dual-arm-handoff');
    assert.equal(declared.structuredContent.stepCount, 4);

    // Verify stored sequence by sequenceId -> PASS
    const verified = await call(4, 'robot_sequence_verify', { sequenceId: 'dual-arm-handoff', workcell });
    assert.equal(verified.isError, false, JSON.stringify(verified.structuredContent));
    assert.equal(verified.structuredContent.status, 'PASS');
    assert.equal(verified.structuredContent.passedSteps, 4);
    assert.equal(verified.structuredContent.failedSteps, 0);

    // Verify misaligned inline sequence -> FAIL at exact step
    const misaligned = {
      ...validSequence,
      steps: validSequence.steps.map(s =>
        s.id === 'carry'
          ? { ...s, commandPose: { position: [85, 0, 60] }, criteria: { maxPositionErrorMm: 1.0 } }
          : s,
      ),
    };
    const failedVerify = await call(5, 'robot_sequence_verify', { sequence: misaligned, workcell });
    assert.equal(failedVerify.isError, false);
    assert.equal(failedVerify.structuredContent.status, 'FAIL');
    assert.equal(failedVerify.structuredContent.firstFailedStepId, 'carry');

    // CLI E2E: robot-sequence declare + verify
    writeFileSync(seqPath, JSON.stringify(validSequence, null, 2), 'utf8');
    writeFileSync(workcellPath, JSON.stringify(workcell, null, 2), 'utf8');
    const cliDocPath = join(dir, 'cli-workcell.bcad');
    const cliDeclareCode = await runCli(['robot-sequence', 'declare', cliDocPath, seqPath]);
    assert.equal(cliDeclareCode, 0);
    const cliVerifyCode = await runCli([
      'robot-sequence', 'verify', cliDocPath,
      '--sequence-id', 'dual-arm-handoff',
      '--workcell', workcellPath,
      '--out', reportPath,
    ]);
    assert.equal(cliVerifyCode, 0);
    const reportJson = JSON.parse(readFileSync(reportPath, 'utf8')) as { status: string; passedSteps: number };
    assert.equal(reportJson.status, 'PASS');
    assert.equal(reportJson.passedSteps, 4);
  } finally {
    mcp.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('robot_continuum_query MCP tool and barocss-cad continuum CLI support FK, IK, interference, export honesty, and risk classification (#4909)', async () => {
  // 1. Risk tier & unified policy alignment
  assert.equal(getMcpToolRiskTier('robot_continuum_query'), 'read');
  const catalogNames = STRUCTURED_MCP_TOOLS.map((s) => s.name);
  assert.ok(catalogNames.includes('robot_continuum_query'));
  const align = verifyCatalogPolicyAlignment(catalogNames);
  assert.deepEqual(align.unmappedPolicyCandidates, []);
  assert.equal(align.missingInCatalog.includes('robot_continuum_query'), false);

  const continuumSpec = {
    version: 1 as const,
    sections: [
      { id: 'sec1', lengthMm: 60, bendingAxes: ['x'] as const, maxCurvaturePerMm: 0.015, stiffnessNmm2: 5000, outerRadiusMm: 5 },
      { id: 'sec2', lengthMm: 50, bendingAxes: ['x'] as const, maxCurvaturePerMm: 0.015, flexure: { hingeCount: 5, thicknessMm: 1.2, widthMm: 12, modulusMPa: 2400, hingeLengthMm: 4 }, outerRadiusMm: 5 },
    ],
    tendons: [
      { id: 't1_pos', waypoints: [{ sectionId: 'sec1', offsetMm: [8, 0] as const }], spoolRadiusMm: 5, maxTensionN: 20 },
      { id: 't1_neg', waypoints: [{ sectionId: 'sec1', offsetMm: [-8, 0] as const }], spoolRadiusMm: 5, maxTensionN: 20 },
      { id: 't2_pos', waypoints: [{ sectionId: 'sec2', offsetMm: [8, 0] as const }], spoolRadiusMm: 5, maxTensionN: 20 },
      { id: 't2_neg', waypoints: [{ sectionId: 'sec2', offsetMm: [-8, 0] as const }], spoolRadiusMm: 5, maxTensionN: 20 },
    ],
  };

  const workDir = mkdtempSync(join(tmpdir(), 'barocss-continuum-cli-'));
  try {
    const docFile = join(workDir, 'arm.bcad');
    writeFileSync(docFile, JSON.stringify({ version: 1, name: 'arm', nodes: [], robot: { version: 1, continuum: continuumSpec } }, null, 2));

    const dispatcher = await createMcpDispatcher({ workspaceDir: workDir, toolExposure: 'full', paramCheck: 'strict' });
    const callTool = async (id: number, name: string, args: Record<string, unknown>) => {
      const resp = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      assert.ok(resp && 'result' in resp);
      const r = resp.result as { isError?: boolean; content: { text: string }[] };
      return { isError: Boolean(r.isError), body: JSON.parse(r.content[0].text) as Record<string, unknown> };
    };

    try {
      // MCP FK -> IK round-trip
      const fkRes = await callTool(1, 'robot_continuum_query', {
        action: 'fk',
        docPath: 'arm.bcad',
        tensionsN: { t1_pos: 4, t2_pos: 3 },
      });
      assert.equal(fkRes.isError, false);
      const fkPayload = fkRes.body.result as { tipPose: { positionMm: [number, number, number]; rotationDeg: [number, number, number] } };
      assert.ok(fkPayload.tipPose.positionMm[0] > 10);

      const ikRes = await callTool(2, 'robot_continuum_query', {
        action: 'ik',
        continuum: continuumSpec,
        target: { positionMm: fkPayload.tipPose.positionMm, rotationDeg: fkPayload.tipPose.rotationDeg, mode: 'pose' },
      });
      assert.equal(ikRes.isError, false);
      const ikPayload = ikRes.body.result as { reached: boolean; positionErrorMm: number };
      assert.equal(ikPayload.reached, true);
      assert.ok(ikPayload.positionErrorMm < 0.05);

      // MCP limit refusal (no silent clamp)
      const overRes = await callTool(3, 'robot_continuum_query', {
        action: 'fk',
        continuum: continuumSpec,
        tensionsN: { t1_pos: 50 },
      });
      assert.equal(overRes.isError, true);
      assert.equal((overRes.body.refusal as { code: string }).code, 'CONTINUUM_TENSION_LIMIT');

      // MCP bent-pose interference
      const intRes = await callTool(4, 'robot_continuum_query', {
        action: 'interference',
        continuum: continuumSpec,
        tensionsN: { t1_pos: 4, t2_pos: 3 },
        obstacles: [{ id: 'probe_sphere', kind: 'sphere', centerMm: fkPayload.tipPose.positionMm, radiusMm: 5 }],
      });
      assert.equal(intRes.isError, false);
      assert.equal((intRes.body.result as { clear: boolean }).clear, false);

      // MCP export honesty (URDF omission + MJCF native)
      const auditRes = await callTool(5, 'robot_continuum_query', { action: 'export_audit', continuum: continuumSpec, format: 'urdf' });
      assert.equal(auditRes.isError, false);
      assert.equal((auditRes.body.result as { supported: boolean; omittedElements: unknown[] }).supported, false);
      assert.equal((auditRes.body.result as { omittedElements: unknown[] }).omittedElements.length, 6);

      const mjcfRes = await callTool(6, 'robot_continuum_query', { action: 'export_mjcf', continuum: continuumSpec, modelName: 'arm2s' });
      assert.equal(mjcfRes.isError, false);
      assert.match((mjcfRes.body.result as { xml: string }).xml, /<spatial name="tendon_t1_pos"/);
    } finally {
      dispatcher.dispose();
    }

    // CLI subcommand smoke (fk + limit refusal)
    const runCaptured = async (argv: string[]) => {
      let stdout = '';
      const origWrite = process.stdout.write.bind(process.stdout);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        return true;
      }) as typeof process.stdout.write;
      try {
        const code = await runCli(argv);
        return { code, body: JSON.parse(stdout) as Record<string, unknown> };
      } finally {
        process.stdout.write = origWrite;
      }
    };

    const cliFk = await runCaptured(['continuum', 'fk', docFile, '--tensions', '{"t1_pos":4,"t2_pos":3}']);
    assert.equal(cliFk.code, 0);
    assert.equal(cliFk.body.ok, true);

    const cliOver = await runCaptured(['continuum', 'fk', docFile, '--tensions', '{"t1_pos":99}']);
    assert.equal(cliOver.code, 1);
    assert.equal((cliOver.body.refusal as { code: string }).code, 'CONTINUUM_TENSION_LIMIT');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('15/15 bidirectional contract parity between ROBOT_MCP_TOOLS, chat/robot.ts ROBOT_TOOLS, policy, and risk registry (#3718)', () => {
  // 1. Exact 15/15 set parity with @barocss/cad-model chat/robot.ts ROBOT_TOOL_NAMES
  const mcpNames = [...ROBOT_MCP_TOOL_NAMES].sort();
  const chatNames = [...ROBOT_TOOL_NAMES].sort();
  assert.equal(mcpNames.length, 15, 'expected all 15 chat robot tools exposed on MCP');
  assert.deepEqual(mcpNames, chatNames, 'ROBOT_MCP_TOOL_NAMES must match chat/robot.ts ROBOT_TOOL_NAMES 1-to-1');

  // 2. Per-tool input_schema property keys and required fields must never drift from chat/robot.ts
  const chatByName = new Map(ROBOT_TOOLS.map((t) => [t.name, t]));
  const structuredByName = new Map(STRUCTURED_MCP_TOOLS.map((t) => [t.name, t]));
  const commandsSchemaNames = new Set(buildCommandsSchemas().mcpStructuredTools.map((t) => t.name));

  for (const mcpTool of ROBOT_MCP_TOOLS) {
    const chatTool = chatByName.get(mcpTool.name);
    assert.ok(chatTool, `missing ${mcpTool.name} in chat/robot.ts ROBOT_TOOLS`);
    const chatProps = Object.keys((chatTool.input_schema as { properties?: Record<string, unknown> }).properties ?? {}).sort();
    const mcpProps = Object.keys(mcpTool.input_schema.properties).sort();
    assert.deepEqual(mcpProps, chatProps, `input_schema.properties drift on "${mcpTool.name}"`);

    const chatReq = [...((chatTool.input_schema as { required?: string[] }).required ?? [])].sort();
    const mcpReq = [...(mcpTool.input_schema.required ?? [])].sort();
    assert.deepEqual(mcpReq, chatReq, `input_schema.required drift on "${mcpTool.name}"`);

    // 3. Every robot tool is registered in STRUCTURED_MCP_TOOLS, commands --schemas, policy, and risk registry
    const structured = structuredByName.get(mcpTool.name);
    assert.ok(structured, `missing ${mcpTool.name} in STRUCTURED_MCP_TOOLS`);
    assert.ok(commandsSchemaNames.has(mcpTool.name), `missing ${mcpTool.name} in commands --schemas`);
    const policy = getToolExposurePolicy(mcpTool.name);
    assert.ok(policy, `missing MCP_UNIFIED_TOOL_POLICIES entry for ${mcpTool.name}`);
    assert.equal(policy.domain, 'robot');
    assert.equal(isToolExposedInProfile(mcpTool.name, 'core'), false);
    assert.equal(isToolExposedInProfile(mcpTool.name, 'full'), true);

    const riskTier = getMcpToolRiskTier(mcpTool.name);
    if (mcpTool.category === 'write') {
      assert.equal(riskTier, 'mutate_doc', `write robot tool ${mcpTool.name} must be mutate_doc`);
      assert.equal(structured.annotations?.readOnlyHint, false, `write robot tool ${mcpTool.name} must declare readOnlyHint: false`);
      assert.equal(policy.sideEffect, 'write_scoped_path');
      assert.equal(isToolExposedInProfile(mcpTool.name, 'verification'), false);
      assert.equal(isToolExposedInProfile(mcpTool.name, 'agent'), true);
    } else if (mcpTool.category === 'export') {
      assert.equal(riskTier, 'consequential', `export robot tool ${mcpTool.name} must be consequential`);
      assert.equal(structured.annotations?.readOnlyHint, false, `export robot tool ${mcpTool.name} must declare readOnlyHint: false`);
      assert.equal(policy.sideEffect, 'write_scoped_path');
    } else if (mcpTool.category === 'read') {
      assert.equal(riskTier, 'read', `read robot tool ${mcpTool.name} must be read`);
      assert.equal(structured.annotations?.readOnlyHint, true, `read robot tool ${mcpTool.name} must declare readOnlyHint: true`);
      assert.equal(policy.sideEffect, 'read_only');
      assert.equal(isToolExposedInProfile(mcpTool.name, 'verification'), true);
    }
  }

  // 4. robot_ik is registered cleanly in catalog, policy, and risk registry while core stays strictly 10
  assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
  const ikSpec = structuredByName.get('robot_ik');
  assert.ok(ikSpec, 'missing robot_ik in STRUCTURED_MCP_TOOLS');
  assert.equal(ikSpec.annotations?.readOnlyHint, true);
  assert.equal(getMcpToolRiskTier('robot_ik'), 'read');
  assert.equal(getToolExposurePolicy('robot_ik')?.domain, 'robot');
  assert.equal(isToolExposedInProfile('robot_ik', 'core'), false);
  assert.equal(isToolExposedInProfile('robot_ik', 'agent'), true);

  const align = verifyCatalogPolicyAlignment(STRUCTURED_MCP_TOOLS.map((t) => t.name));
  assert.equal(align.aligned, true, JSON.stringify(align));
});

test('single-session E2E: doc_open -> get_joints -> set_joints -> set_frames -> FK/IK -> set_pose -> set_waypoint -> check_path/play_motion/sweep_path/size_actuators -> export_mjcf/urdf bundle + SHA-256 hashes (#3718)', async () => {
  const workDir = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-robot-e2e-3718-')));
  const fixturePath = resolve(import.meta.dirname, '../../barocss-cad/conformance/rm/urdf-2r/robot.bcad');
  const arm6rFixturePath = resolve(import.meta.dirname, '../../barocss-cad/conformance/rm/arm-6r/robot.bcad');
  const docPath = join(workDir, 'urdf-2r.bcad');
  const arm6rPath = join(workDir, 'arm-6r.bcad');
  copyFileSync(fixturePath, docPath);
  copyFileSync(arm6rFixturePath, arm6rPath);

  const dispatcher = await createMcpDispatcher({
    workspaceDir: workDir,
    toolExposure: 'full',
    paramCheck: 'strict',
    loadEnvPlugins: false,
  });

  const callTool = async (id: number, name: string, args: Record<string, unknown> = {}) => {
    const resp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    assert.ok(resp && 'result' in resp, `missing result for ${name}`);
    const res = resp.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    return { isError: res.isError === true, data: res.structuredContent };
  };

  const sha256File = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

  try {
    // 1. Open sample 2R robot document
    const opened = await callTool(1, 'doc_open', { path: docPath });
    assert.equal(opened.isError, false, JSON.stringify(opened.data));
    const digest0 = String(opened.data.digest);

    // 2. Inspect joints
    const jointsRes = await callTool(2, 'get_joints');
    assert.equal(jointsRes.isError, false, JSON.stringify(jointsRes.data));
    const jointsContent = jointsRes.data.content as { joints: Array<{ key: string; type: string; child: string }> };
    const movingJoints = jointsContent.joints.filter((j) => j.type !== 'fixed');
    assert.ok(movingJoints.length >= 2, `expected >= 2 moving joints, got ${movingJoints.length}`);
    const j1 = movingJoints[0].key;
    const j2 = movingJoints[1].key;
    const endLink = movingJoints[movingJoints.length - 1].child;

    // 3. Configure joint limits via set_joints (persists to session + disk & bumps content digest)
    const setJointsRes = await callTool(3, 'set_joints', {
      joints: {
        [j1]: { lower: -120, upper: 120, effort: 25000, velocity: 180 },
        [j2]: { lower: -120, upper: 120, effort: 15000, velocity: 180 },
      },
    });
    assert.equal(setJointsRes.isError, false, JSON.stringify(setJointsRes.data));
    assert.equal(setJointsRes.data.changed, true);
    const digestAfterJoints = String(setJointsRes.data.digest);
    assert.notEqual(digestAfterJoints, digest0, 'set_joints must update document content digest');
    assert.equal(setJointsRes.data.savedPath, docPath);

    // 4. Add a TCP frame on the end link via set_frames
    const setFramesRes = await callTool(4, 'set_frames', {
      frames: {
        tcp: { link: endLink, position: [10, 0, 15], rotation: [0, 0, 0], kind: 'tool' },
      },
    });
    assert.equal(setFramesRes.isError, false, JSON.stringify(setFramesRes.data));
    assert.equal(setFramesRes.data.changed, true);
    const digestAfterFrames = String(setFramesRes.data.digest);
    assert.notEqual(digestAfterFrames, digestAfterJoints, 'set_frames must update document content digest');
    const revAfterFrames = dispatcher.getSessionState().revision;

    // 5. Evaluate FK at a non-zero joint pose and verify set_pose preview does not mutate doc
    const targetPoseValues = { [j1]: 30, [j2]: -25 };
    const fkRes = await callTool(5, 'forward_kinematics', { values: targetPoseValues });
    assert.equal(fkRes.isError, false, JSON.stringify(fkRes.data));
    const fkContent = fkRes.data.content as {
      links: Array<{ link: string; position: [number, number, number]; rotation: [number, number, number] }>;
      frames: Array<{ frame: string; position: [number, number, number]; rotation: [number, number, number] }>;
    };
    const tcpAtPose = fkContent.frames.find((f) => f.frame === 'tcp');
    assert.ok(tcpAtPose, 'expected tcp frame pose in forward_kinematics output');

    const poseRes = await callTool(6, 'set_pose', { values: targetPoseValues });
    assert.equal(poseRes.isError, false, JSON.stringify(poseRes.data));
    assert.equal(poseRes.data.changed, false);
    assert.equal(dispatcher.getSessionState().revision, revAfterFrames);

    // 6. Solve rigid-body IK (position mode on tcp frame & link) back to FK pose
    const ikFrameRes = await callTool(7, 'robot_ik', {
      frame: 'tcp',
      position: tcpAtPose.position,
      mode: 'position',
      start: { [j1]: 15, [j2]: -10 },
    });
    assert.equal(ikFrameRes.isError, false, JSON.stringify(ikFrameRes.data));
    const ikFrameData = ikFrameRes.data.content as { reached: boolean; errorMm: number; values: Record<string, number> };
    assert.equal(ikFrameData.reached, true, JSON.stringify(ikFrameData));
    assert.ok(ikFrameData.errorMm < 0.1, `expected IK errorMm < 0.1, got ${ikFrameData.errorMm}`);

    const endLinkFk = fkContent.links.find((l) => l.link === endLink)!;
    const ikLinkRes = await callTool(8, 'robot_ik', {
      link: endLink,
      position: endLinkFk.position,
      mode: 'position',
    });
    assert.equal(ikLinkRes.isError, false, JSON.stringify(ikLinkRes.data));
    assert.equal((ikLinkRes.data.content as { reached: boolean }).reached, true);

    // 7. Record motion waypoints + limits via set_waypoint, then verify check_path & play_motion
    const wp1 = await callTool(9, 'set_waypoint', {
      motion: 'pick',
      values: { [j1]: 0, [j2]: 0 },
      limits: { default: { velocity: 90, acceleration: 180 } },
    });
    assert.equal(wp1.isError, false, JSON.stringify(wp1.data));
    assert.equal(wp1.data.changed, true);

    const wp2 = await callTool(10, 'set_waypoint', {
      motion: 'pick',
      values: { [j1]: 25, [j2]: -20 },
    });
    assert.equal(wp2.isError, false, JSON.stringify(wp2.data));
    assert.equal(wp2.data.changed, true);
    assert.notEqual(String(wp2.data.digest), digestAfterFrames, 'set_waypoint must update document content digest');

    const checkPathRes = await callTool(11, 'check_path', { motion: 'pick' });
    assert.equal(checkPathRes.isError, false, JSON.stringify(checkPathRes.data));
    assert.equal((checkPathRes.data.content as { motion: string }).motion, 'pick');

    const playRes = await callTool(12, 'play_motion', { motion: 'pick', samples: 8 });
    assert.equal(playRes.isError, false, JSON.stringify(playRes.data));
    const playContent = playRes.data.content as { samples: unknown[]; duration: number };
    assert.equal(playContent.samples.length, 8);
    assert.ok(playContent.duration > 0);

    // 8. Exercise sweep_path, link_inertia, gravity_torques, motion_torques, size_actuators
    const sweepRes = await callTool(13, 'sweep_path', { from: { [j1]: 0, [j2]: 0 }, to: { [j1]: 20, [j2]: -15 } });
    assert.equal(sweepRes.isError, false, JSON.stringify(sweepRes.data));

    const inertiaRes = await callTool(14, 'link_inertia');
    assert.equal(inertiaRes.isError, false, JSON.stringify(inertiaRes.data));

    const gravRes = await callTool(15, 'gravity_torques', { values: targetPoseValues });
    assert.equal(gravRes.isError, false, JSON.stringify(gravRes.data));

    const moveRes = await callTool(16, 'motion_torques', {
      from: { [j1]: 0, [j2]: 0 },
      to: { [j1]: 25, [j2]: -20 },
      profile: 'trapezoid',
      limits: { velocity: 90, acceleration: 180 },
    });
    assert.equal(moveRes.isError, false, JSON.stringify(moveRes.data));

    const sizeRes = await callTool(17, 'size_actuators', {
      from: { [j1]: 0, [j2]: 0 },
      to: { [j1]: 25, [j2]: -20 },
      profile: 'trapezoid',
      limits: { velocity: 90, acceleration: 180 },
      dwell: 0.25,
    });
    assert.equal(sizeRes.isError, false, JSON.stringify(sizeRes.data));
    assert.ok(Array.isArray((sizeRes.data.content as { joints?: unknown[] }).joints));

    // 9. Export MJCF bundle (XML + mesh .stl files) and verify every on-disk SHA-256 hash matches exportHashes
    const mjcfOut = join(workDir, 'exports/mjcf/arm2r.xml');
    const mjcfRes = await callTool(18, 'export_mjcf', { name: 'arm2r', out: mjcfOut });
    assert.equal(mjcfRes.isError, false, JSON.stringify(mjcfRes.data));
    assert.equal(mjcfRes.data.out, mjcfOut);
    assert.ok(existsSync(mjcfOut), 'MJCF XML must be written to disk');

    const mjcfHashes = mjcfRes.data.exportHashes as {
      xmlSha256: string;
      bundleSha256: string;
      files: Array<{ path: string; bytes: number; sha256: string }>;
    };
    const mjcfWritten = mjcfRes.data.writtenFiles as Array<{ path: string; outPath: string; bytes: number; sha256: string }>;
    assert.match(mjcfHashes.xmlSha256, /^[a-f0-9]{64}$/);
    assert.match(mjcfHashes.bundleSha256, /^[a-f0-9]{64}$/);
    assert.equal(mjcfHashes.xmlSha256, sha256File(mjcfOut), 'on-disk MJCF XML SHA-256 must match exportHashes.xmlSha256');
    assert.ok(mjcfHashes.files.length > 0, 'expected non-empty MJCF mesh bundle');
    assert.equal(mjcfWritten.length, mjcfHashes.files.length);
    for (let i = 0; i < mjcfHashes.files.length; i++) {
      assert.match(mjcfHashes.files[i].sha256, /^[a-f0-9]{64}$/, `missing mesh sha256 for ${mjcfHashes.files[i].path}`);
      assert.ok(existsSync(mjcfWritten[i].outPath), `mesh file missing on disk: ${mjcfWritten[i].outPath}`);
      assert.equal(sha256File(mjcfWritten[i].outPath), mjcfHashes.files[i].sha256);
      assert.equal(mjcfWritten[i].sha256, mjcfHashes.files[i].sha256);
    }

    // Verify deterministic bundleSha256 without disk write
    const mjcfInlineRes = await callTool(19, 'export_mjcf', { name: 'arm2r' });
    assert.equal(mjcfInlineRes.isError, false);
    assert.equal(mjcfInlineRes.data.out, null);
    assert.deepEqual(mjcfInlineRes.data.exportHashes, mjcfHashes);

    // 10. Export URDF bundle (XML + mesh .stl files) and verify on-disk SHA-256 hashes
    const urdfOut = join(workDir, 'exports/urdf/arm2r.urdf');
    const urdfRes = await callTool(20, 'export_urdf', { name: 'arm2r', out: urdfOut });
    assert.equal(urdfRes.isError, false, JSON.stringify(urdfRes.data));
    const urdfHashes = urdfRes.data.exportHashes as {
      xmlSha256: string;
      bundleSha256: string;
      files: Array<{ path: string; bytes: number; sha256: string }>;
    };
    const urdfWritten = urdfRes.data.writtenFiles as Array<{ path: string; outPath: string; bytes: number; sha256: string }>;
    assert.equal(urdfHashes.xmlSha256, sha256File(urdfOut));
    assert.ok(urdfWritten.length > 0);
    for (let i = 0; i < urdfWritten.length; i++) {
      assert.ok(existsSync(urdfWritten[i].outPath));
      assert.equal(sha256File(urdfWritten[i].outPath), urdfHashes.files[i].sha256);
    }

    // 11. 6-DOF full pose IK round-trip on arm-6r fixture
    assert.equal((await callTool(21, 'doc_open', { path: arm6rPath })).isError, false);
    assert.equal(
      (await callTool(22, 'set_frames', {
        frames: { tcp: { link: 'l6', position: [5, -3, 40], rotation: [0, 90, 0], kind: 'tool' } },
      })).isError,
      false,
    );
    const arm6Joints = ((await callTool(23, 'get_joints')).data.content as { joints: Array<{ key: string; type: string }> }).joints
      .filter((j) => j.type !== 'fixed')
      .map((j) => j.key);
    const pose6: Record<string, number> = Object.fromEntries(arm6Joints.map((k, idx) => [k, (idx % 2 === 0 ? 15 : -12)]));
    const fk6 = await callTool(24, 'forward_kinematics', { values: pose6 });
    assert.equal(fk6.isError, false, JSON.stringify(fk6.data));
    const tcp6 = (fk6.data.content as { frames: Array<{ frame: string; position: [number, number, number]; rotation: [number, number, number] }> }).frames.find((f) => f.frame === 'tcp')!;
    const ik6 = await callTool(25, 'robot_ik', {
      frame: 'tcp',
      position: tcp6.position,
      rotation: tcp6.rotation,
      mode: 'pose',
    });
    assert.equal(ik6.isError, false, JSON.stringify(ik6.data));
    const ik6Data = ik6.data.content as { reached: boolean; errorMm: number; errorDeg: number };
    assert.equal(ik6Data.reached, true, JSON.stringify(ik6Data));
    assert.ok(ik6Data.errorMm < 0.1, `expected 6-DOF IK errorMm < 0.1, got ${ik6Data.errorMm}`);
    assert.ok(ik6Data.errorDeg < 0.1, `expected 6-DOF IK errorDeg < 0.1, got ${ik6Data.errorDeg}`);
  } finally {
    dispatcher.dispose();
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('robot MCP adversarial security: core profile blocks, null/non-object/NaN/Infinity/prototype-pollution, symlink/traversal escapes, and typed solver refusals (#3718)', async () => {
  // 1. Direct unit checks for null/non-object/prototype-pollution/NaN/Infinity on handleRobotMcpTool
  const noopDeps = { runRobotTool: async () => ({ content: {}, changed: false, summary: 'ok' }) };
  for (const badArgs of [null, 'bad', 42, [1, 2]]) {
    const res = await handleRobotMcpTool('get_joints', badArgs, noopDeps);
    assert.equal(res.ok, false);
    assert.equal(res.refusal.code, ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT);
  }
  for (const payload of [
    JSON.parse('{"values":{"__proto__":1}}'),
    { joints: { constructor: { lower: -10 } } },
    { frames: { prototype: { link: 'base' } } },
    { values: { j1: Number.POSITIVE_INFINITY } },
    { values: { j1: Number.NEGATIVE_INFINITY } },
    { values: { j1: Number.NaN } },
  ]) {
    assert.notEqual(validateRobotInputSafety(payload, 'test_tool'), null);
  }

  // 2. Core profile blocks ALL robot write/read/export/IK tools cleanly with PROFILE_RESTRICTED
  const coreMcp = await createMcpDispatcher({ toolExposure: 'core', loadEnvPlugins: false });
  try {
    for (const toolName of [
      'get_joints',
      'set_joints',
      'set_frames',
      'set_waypoint',
      'sweep_path',
      'play_motion',
      'size_actuators',
      'export_mjcf',
      'export_urdf',
      'robot_ik',
    ]) {
      const resp = await coreMcp.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: toolName, arguments: {} },
      });
      const res = resp?.result as { isError: boolean; structuredContent: { refusal?: { code?: string } } };
      assert.equal(res.isError, true, `${toolName} must be refused in core profile`);
      assert.equal(res.structuredContent.refusal?.code, 'PROFILE_RESTRICTED', `expected PROFILE_RESTRICTED for ${toolName}`);
    }
  } finally {
    coreMcp.dispose();
  }

  // 3. Live MCP with paramCheck: 'off' still refuses null/array/proto-pollution/NaN/Infinity, symlink/traversal escapes, and typed solver refusals
  const workDir = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-robot-sec-3718-')));
  const outsideDir = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-robot-outside-3718-')));
  const fixturePath = resolve(import.meta.dirname, '../../barocss-cad/conformance/rm/urdf-2r/robot.bcad');
  const docPath = join(workDir, 'urdf-2r.bcad');
  copyFileSync(fixturePath, docPath);
  const escapeLink = join(workDir, 'escape_link');
  symlinkSync(outsideDir, escapeLink);

  const mcp = await createMcpDispatcher({
    workspaceDir: workDir,
    toolExposure: 'full',
    paramCheck: 'off',
    loadEnvPlugins: false,
  });

  const callRaw = async (id: number, name: string, rawArguments: unknown) => {
    const resp = await mcp.handleMessage({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: rawArguments },
    });
    const res = resp?.result as { isError: boolean; structuredContent: { refusal?: { code?: string; message?: string } } };
    return { isError: res.isError === true, refusal: res.structuredContent.refusal };
  };

  try {
    assert.equal((await callRaw(1, 'doc_open', { path: docPath })).isError, false);

    // Null / array / primitive arguments refused without TypeError
    for (const bad of [null, [], 'str', 123]) {
      const r1 = await callRaw(2, 'set_joints', bad);
      assert.equal(r1.isError, true);
      assert.equal(r1.refusal?.code, 'ROBOT_INVALID_INPUT');

      const r2 = await callRaw(3, 'robot_ik', bad);
      assert.equal(r2.isError, true);
      assert.equal(r2.refusal?.code, 'ROBOT_INVALID_INPUT');
    }

    // Prototype pollution & non-finite numbers refused across robot tools
    const protoPose = await callRaw(4, 'set_pose', JSON.parse('{"values":{"__proto__":10}}'));
    assert.equal(protoPose.isError, true);
    assert.equal(protoPose.refusal?.code, 'ROBOT_INVALID_INPUT');

    const protoFrames = await callRaw(5, 'set_frames', { frames: { constructor: { link: 'base' } } });
    assert.equal(protoFrames.isError, true);
    assert.equal(protoFrames.refusal?.code, 'ROBOT_INVALID_INPUT');

    const infIk = await callRaw(6, 'robot_ik', { link: 'l2', position: [0, Number.POSITIVE_INFINITY, 0] });
    assert.equal(infIk.isError, true);
    assert.equal(infIk.refusal?.code, 'ROBOT_INVALID_INPUT');

    // Path traversal & symlink escape refused BEFORE writing XML or meshes
    const traversal = await callRaw(7, 'export_mjcf', { name: 'arm', out: '../escaped.xml' });
    assert.equal(traversal.isError, true);
    assert.equal(traversal.refusal?.code, 'FILE_SCOPE_DENIED');

    const symlinkEscape = await callRaw(8, 'export_mjcf', { name: 'arm', out: join(escapeLink, 'arm.xml') });
    assert.equal(symlinkEscape.isError, true);
    assert.ok(
      symlinkEscape.refusal?.code === 'SYMLINK_ESCAPE_DENIED' || symlinkEscape.refusal?.code === 'FILE_SCOPE_DENIED',
      `expected symlink escape refusal, got ${symlinkEscape.refusal?.code}`,
    );
    assert.equal(existsSync(join(outsideDir, 'arm.xml')), false, 'symlink escape must never write XML outside workspace');
    assert.equal(existsSync(join(outsideDir, 'meshes')), false, 'symlink escape must never write meshes outside workspace');

    // Typed solver refusals forwarded cleanly (no silent failures)
    const missingMotion = await callRaw(9, 'check_path', { motion: 'does_not_exist' });
    assert.equal(missingMotion.isError, true);
    assert.equal(missingMotion.refusal?.code, 'MOTION_UNKNOWN');

    const playMissing = await callRaw(10, 'play_motion', { motion: 'does_not_exist' });
    assert.equal(playMissing.isError, true);
    assert.equal(playMissing.refusal?.code, 'MOTION_UNKNOWN');

    const noFrame = await callRaw(11, 'robot_ik', { frame: 'missing_tcp', position: [0, 0, 10] });
    assert.equal(noFrame.isError, true);
    assert.equal(noFrame.refusal?.code, 'NO_FRAME');

    const noLink = await callRaw(12, 'robot_ik', { link: 'missing_link', position: [0, 0, 10] });
    assert.equal(noLink.isError, true);
    assert.equal(noLink.refusal?.code, 'NO_LINK');

    const unknownJoint = await callRaw(13, 'set_pose', { values: { bogus_joint: 10 } });
    assert.equal(unknownJoint.isError, true);
    assert.equal(unknownJoint.refusal?.code, 'JOINT_UNKNOWN');
  } finally {
    mcp.dispose();
    rmSync(workDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});
