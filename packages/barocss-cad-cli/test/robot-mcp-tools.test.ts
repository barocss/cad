import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { getMcpToolRiskTier, verifyCatalogPolicyAlignment } from '../src/mcpProfilePolicy.ts';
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
