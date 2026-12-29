import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import {
  CORE_MCP_TOOL_NAMES,
  DEFAULT_RUN_SCRIPT_LIMITS,
  RepairLoopBudgetController,
  STRUCTURED_MCP_TOOLS,
  buildCommandsSchemas,
  checkRunScriptBudget,
  createMcpDispatcher,
  evaluateSinglePass,
  isReadOnlyScriptQuery,
  isRunScriptExposed,
  runCli,
  validateRunScriptRequest,
} from '../src/index.ts';

describe('runScriptContract (#4792)', () => {
  it('accepts valid scripts, records read-only queries, and respects profile exposure', () => {
    assert.equal(isRunScriptExposed('core'), false);
    assert.equal(isRunScriptExposed('full'), true);
    assert.equal(isReadOnlyScriptQuery('volume'), true);
    assert.equal(isReadOnlyScriptQuery('delete_body'), false);

    const source = [
      'const v = volume(enclosure);',
      'const b = bbox(enclosure);',
      'if (v > 1000) { check = requirements_check(enclosure); }',
    ].join('\n');

    const res = validateRunScriptRequest({ source, dryRun: true, expectedRevision: 5 }, 5);
    assert.equal(res.ok, true);
    assert.equal(res.dryRun, true);
    assert.equal(res.rejection, null);
    assert.deepEqual(res.queriesUsed, ['volume', 'bbox', 'requirements_check']);

    const coreBlocked = validateRunScriptRequest({ source, profile: 'core' }, 5);
    assert.equal(coreBlocked.ok, false);
    assert.equal(coreBlocked.rejection?.code, 'profile_restricted');
    assert.equal(coreBlocked.rejection?.applied, false);
  });

  it('rejects forbidden constructs, disabled assembly scope, and revision mismatch with line numbers', () => {
    const evalRes = validateRunScriptRequest({ source: 'let x = 1;\neval("bad");' }, 3);
    assert.equal(evalRes.ok, false);
    assert.equal(evalRes.rejection?.code, 'forbidden_construct');
    assert.equal(evalRes.rejection?.line, 2);
    assert.equal(evalRes.rejection?.atomic, true);

    const asmRes = validateRunScriptRequest({ source: 'assembly.addMate(a, b);' }, 3);
    assert.equal(asmRes.ok, false);
    assert.equal(asmRes.rejection?.code, 'assembly_scope_disabled');
    assert.equal(asmRes.rejection?.line, 1);

    const asmAllowed = validateRunScriptRequest(
      { source: 'assembly.addMate(a, b);', allowAssembly: true },
      3,
    );
    assert.equal(asmAllowed.ok, true);

    const revRes = validateRunScriptRequest({ source: 'const v = volume(a);', expectedRevision: 2 }, 3);
    assert.equal(revRes.ok, false);
    assert.equal(revRes.rejection?.code, 'revision_mismatch');
  });

  it('enforces char, call, and iteration budgets', () => {
    const tooLarge = 'a'.repeat(DEFAULT_RUN_SCRIPT_LIMITS.maxChars + 1);
    const sizeRes = validateRunScriptRequest({ source: tooLarge }, 1);
    assert.equal(sizeRes.ok, false);
    assert.equal(sizeRes.rejection?.code, 'source_too_large');

    const callReject = checkRunScriptBudget(201, 10, 14);
    assert.equal(callReject?.code, 'call_limit_exceeded');
    assert.equal(callReject?.line, 14);

    const iterReject = checkRunScriptBudget(10, 2001, 22);
    assert.equal(iterReject?.code, 'iteration_limit_exceeded');
    assert.equal(iterReject?.line, 22);

    assert.equal(checkRunScriptBudget(200, 2000, 1), null);
  });

  it('registers run_script in structured MCP full profile & commands --schemas while restricting core profile', async () => {
    // 10-tool core budget remains untouched; run_script is full-profile only
    assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
    assert.equal(CORE_MCP_TOOL_NAMES.has('run_script'), false);
    const schema = STRUCTURED_MCP_TOOLS.find(t => t.name === 'run_script');
    assert.ok(schema, 'run_script must be registered in STRUCTURED_MCP_TOOLS');
    assert.match(schema.description, /core/i);
    assert.match(schema.description, /assembly/i);
    assert.ok(
      buildCommandsSchemas().mcpStructuredTools.some(t => t.name === 'run_script'),
      'commands --schemas catalog must include run_script',
    );

    const coreMcp = await createMcpDispatcher({ toolExposure: 'core' });
    try {
      const listResp = await coreMcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const listed = (listResp?.result as { tools: Array<{ name: string }> }).tools;
      assert.equal(listed.some(t => t.name === 'run_script'), false);

      // Direct call under core profile must be refused cleanly with zero mutation
      const revBefore = coreMcp.getSessionState().revision;
      const blocked = await coreMcp.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'run_script', arguments: { source: 'box({ w: 10, d: 10, h: 10 })' } },
      });
      const res = blocked?.result as { isError: boolean; structuredContent: { refusal?: { code?: string; details?: { applied?: boolean } } } };
      assert.equal(res.isError, true);
      assert.equal(res.structuredContent.refusal?.code, 'PROFILE_RESTRICTED');
      assert.equal(res.structuredContent.refusal?.details?.applied, false);
      assert.equal(coreMcp.getSessionState().revision, revBefore);
    } finally {
      coreMcp.dispose();
    }
  });

  it('executes single-call query-and-branch enclosure modeling via structured MCP with dryRun, revision pin, and atomic rollback', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-run-script-4792-'));
    const bcadPath = join(dir, 'enclosure.bcad');
    const mcp = await createMcpDispatcher({
      workspaceDir: dir,
      toolExposure: 'full',
      paramCheck: 'strict',
    });
    const call = async (id: number, name: string, args: Record<string, unknown> = {}) => {
      const resp = await mcp.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      assert.ok(resp && resp.result);
      return resp.result as { isError: boolean; structuredContent: Record<string, unknown> };
    };

    try {
      // Full profile advertises run_script
      const listResp = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      assert.ok((listResp?.result as { tools: Array<{ name: string }> }).tools.some(t => t.name === 'run_script'));

      const created = await call(2, 'doc_create', { path: bcadPath });
      assert.equal(created.isError, false);
      const rev0 = mcp.getSessionState().revision;

      // Enclosure script: creates box + shell, sets volume requirement, loops reading volume() & requirements_check() to adjust wall thickness
      const enclosureScript = [
        'const body = box({ w: 80, d: 60, h: 40 })',
        'const hDist = measure_distance(body.top, body.bottom)',
        'const cornerDeg = measure_angle(body.top, body.side0)',
        'const bb = bbox(body)',
        'const fp = feature_props(body)',
        'const topFace = face_props(body.top)',
        'const sh = shell(body.top, { t: 1.5 })',
        'requirements([{ id: "enc-vol", source: "volume >= 32000", hard: true, check: { op: ">=", query: { fn: "volume" }, value: 32000 } }])',
        'for (const step of range(6)) {',
        '  const chk = requirements_check()',
        '  const v = volume(sh)',
        '  const m = mass(sh)',
        '  if (!chk.ok && v < 32000 && m > 0) {',
        '    edit(sh, { t: 2 + step * 0.5 })',
        '  }',
        '}',
        'if (hDist == 40 && cornerDeg == 90 && bb.height == 40 && fp.kind == "extrude" && topFace.kind == "plane") {',
        '  fillet([edge(body.bottom, body.side0)], { radius: 2 })',
        '}',
      ].join('\n');

      // 1. dryRun verifies without mutating session revision
      const dry = await call(3, 'run_script', { source: enclosureScript, dryRun: true, expectedRevision: rev0 });
      assert.equal(dry.isError, false, JSON.stringify(dry.structuredContent));
      assert.equal(dry.structuredContent.dryRun, true);
      assert.equal(dry.structuredContent.rolledBack, false);
      assert.equal(mcp.getSessionState().revision, rev0);
      assert.ok((dry.structuredContent.volumeMm3 as number) >= 32000);
      assert.ok((dry.structuredContent.queriesUsed as string[]).includes('requirements_check'));

      // 2. Stale expectedRevision is refused cleanly
      const stale = await call(4, 'run_script', { source: enclosureScript, expectedRevision: '0000000000000000' });
      assert.equal(stale.isError, true);
      assert.equal((stale.structuredContent.refusal as { details?: { applied?: boolean } }).details?.applied, false);
      assert.equal(mcp.getSessionState().revision, rev0);

      // 3. Forbidden construct (eval) and disabled assembly scope are refused with line numbers & zero mutation
      const evil = await call(5, 'run_script', { source: 'const a = 1\neval("process.exit(1)")' });
      assert.equal(evil.isError, true);
      assert.equal((evil.structuredContent.refusal as { code?: string; details?: { line?: number; applied?: boolean } }).code, 'FORBIDDEN_CONSTRUCT');
      assert.equal((evil.structuredContent.refusal as { details?: { line?: number } }).details?.line, 2);
      assert.equal(mcp.getSessionState().revision, rev0);

      const asmBlocked = await call(6, 'run_script', { source: 'const b = box({ w: 10, d: 10, h: 10 })\nadd_part({ name: "Bracket" })' });
      assert.equal(asmBlocked.isError, true);
      assert.equal((asmBlocked.structuredContent.refusal as { code?: string; details?: { line?: number } }).code, 'ASSEMBLY_SCOPE_DISABLED');
      assert.equal((asmBlocked.structuredContent.refusal as { details?: { line?: number } }).details?.line, 2);
      assert.equal(mcp.getSessionState().revision, rev0);

      // 4. Mid-script runtime failure rolls back atomically with exact line number
      const badRuntime = await call(7, 'run_script', {
        source: 'const b = box({ w: 20, d: 20, h: 10 })\nconst bad = sqrt(-4)',
      });
      assert.equal(badRuntime.isError, true);
      assert.equal((badRuntime.structuredContent.refusal as { code?: string }).code, 'SCRIPT_TYPE');
      assert.equal((badRuntime.structuredContent.refusal as { details?: { line?: number; rolledBack?: boolean } }).details?.line, 2);
      assert.equal((badRuntime.structuredContent.refusal as { details?: { rolledBack?: boolean } }).details?.rolledBack, true);
      assert.equal(mcp.getSessionState().revision, rev0);

      // 5. Real commit succeeds in one MCP call and passes `check` requirements
      const committed = await call(8, 'run_script', { source: enclosureScript, expectedRevision: rev0 });
      assert.equal(committed.isError, false, JSON.stringify(committed.structuredContent));
      assert.equal(committed.structuredContent.dryRun, false);
      assert.equal(committed.structuredContent.rolledBack, false);
      assert.notEqual(committed.structuredContent.revisionAfter, rev0);
      assert.ok((committed.structuredContent.volumeMm3 as number) >= 32000);

      const checked = await call(9, 'check', {});
      assert.equal(checked.isError, false, JSON.stringify(checked.structuredContent));
      assert.equal(checked.structuredContent.ok, true);
    } finally {
      mcp.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs single-pass eval --json with topology, exports, semantic hints, failureSignature & repairLoopBudget compatibility (#4927)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'barocss-eval-4927-'));
    try {
      // 1. Standalone .bcad single-pass evaluation + all 5 exports from ONE evaluateDoc pass
      const boxDoc: StudioDoc = {
        ...emptyDoc(),
        nodes: [
          { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
          { kind: 'extrude', sketch: 0, height: 12 },
        ],
      };
      let docEvalCalls = 0;
      const outBcad = join(dir, 'part.bcad');
      const outStep = join(dir, 'part.step');
      const outStl = join(dir, 'part.stl');
      const outGlb = join(dir, 'part.glb');
      const outSvg = join(dir, 'part.svg');
      const resDoc = await evaluateSinglePass({
        doc: boxDoc,
        exports: { out: outBcad, step: outStep, stl: outStl, glb: outGlb, drawingSvg: outSvg },
        evaluateDocFn: (d, a, b, c) => {
          docEvalCalls += 1;
          return evaluateDoc(d, a, b, c);
        },
      });
      assert.equal(docEvalCalls, 1, 'doc eval + all 5 exports must call evaluateDoc strictly once');
      assert.equal(resDoc.verdict.evalPassCount, 1);
      assert.equal(resDoc.verdict.ok, true);
      assert.equal(resDoc.verdict.exitCode, 0);
      assert.equal(resDoc.verdict.failureSignature, null);
      assert.equal(resDoc.bodies.length, 1);
      const b0 = resDoc.bodies[0];
      assert.equal(b0.valid, true);
      assert.equal(b0.watertight, true);
      assert.equal(b0.manifold, true);
      assert.equal(b0.openShells, 0);
      assert.equal(b0.boundaryEdges, 0);
      assert.equal(b0.genus, 0);
      assert.equal(b0.faces, 6);
      assert.equal(b0.edges, 12);
      assert.ok(Math.abs((b0.volumeMm3 ?? 0) - 14400) < 1e-3);
      assert.equal(resDoc.verdict.wrote.length, 5);
      for (const p of [outBcad, outStep, outStl, outGlb, outSvg]) {
        assert.equal(existsSync(p), true, `expected exported artifact ${p}`);
        assert.ok(statSync(p).size > 32, `expected non-empty artifact ${p}`);
      }
      assert.match(readFileSync(outSvg, 'utf8'), /<svg/);

      // 2. Semantic hint: BOOLEAN_NOOP_CUT (disjoint difference refusal AND zero-delta duplicate hole!) with exact line number
      const noopCutScript = [
        'const a = box({ w: 20, d: 20, h: 10 })',
        'const miss = box({ w: 5, d: 5, h: 5, x: 100, y: 100, z: 0 })',
        'difference([a, miss])',
      ].join('\n');
      const noopRes = await evaluateSinglePass({ source: noopCutScript });
      const noopHint = noopRes.hints.find(h => h.code === 'BOOLEAN_NOOP_CUT');
      assert.ok(noopHint, `expected BOOLEAN_NOOP_CUT hint on disjoint difference, got: ${JSON.stringify(noopRes.hints)}`);
      assert.equal(noopHint.line, 3);
      assert.match(noopHint.repairHint, /intersects|depth|position/i);

      // Also verify Δvolume === 0 on a non-refusing duplicate cut (same hole twice on a.top)
      const dupHoleScript = [
        'const a = box({ w: 30, d: 30, h: 10 })',
        'hole(a.top, { d: 6, x: 15, y: 15 })',
        'hole(a.top, { d: 6, x: 15, y: 15 })',
      ].join('\n');
      const dupHoleRes = await evaluateSinglePass({ source: dupHoleScript });
      const dupHint = dupHoleRes.hints.find(h => h.code === 'BOOLEAN_NOOP_CUT');
      assert.ok(dupHint, `expected BOOLEAN_NOOP_CUT on Δvolume===0 cut, got: ${JSON.stringify({ verdict: dupHoleRes.verdict, hints: dupHoleRes.hints })}`);
      assert.equal(dupHint.line, 3);

      // 3. Semantic hint: KISSING_CONTACT_MULTI_BODY (tangent boxes at x=20)
      const kissingScript = [
        'const a = box({ w: 20, d: 20, h: 10, x: 0, y: 0, z: 0 })',
        'const b = box({ w: 20, d: 20, h: 10, x: 20, y: 0, z: 0 })',
      ].join('\n');
      const kissingRes = await evaluateSinglePass({ source: kissingScript });
      assert.ok(
        kissingRes.hints.some(h => h.code === 'KISSING_CONTACT_MULTI_BODY'),
        `expected KISSING_CONTACT_MULTI_BODY hint, got: ${JSON.stringify(kissingRes.hints)}`,
      );

      // 4. Semantic hint: SKIN_WALL_WARNING (thin <= 0.05 mm leftover sliver)
      const skinScript = [
        'const a = box({ w: 20, d: 20, h: 10, x: 0, y: 0, z: 0 })',
        'const c = box({ w: 20, d: 20, h: 9.98, x: 0, y: 0, z: 0.02 })',
        'difference([a, c])',
      ].join('\n');
      const skinRes = await evaluateSinglePass({ source: skinScript });
      const skinHint = skinRes.hints.find(h => h.code === 'SKIN_WALL_WARNING');
      assert.ok(skinHint, `expected SKIN_WALL_WARNING hint, got: ${JSON.stringify(skinRes.hints)}`);
      assert.equal(skinHint.line, 3);

      // 5. Semantic hint: FILLET_OVERFLOW_SUGGEST + deterministic failureSignature compatible with RepairLoopBudgetController
      const badFilletScript = [
        'const b = box({ w: 10, d: 10, h: 10 })',
        'fillet([edge(b.top, b.side0)], { radius: 50 })',
      ].join('\n');
      const filletRes = await evaluateSinglePass({ source: badFilletScript });
      assert.equal(filletRes.verdict.ok, false);
      assert.equal(filletRes.verdict.exitCode, 1);
      const filletHint = filletRes.hints.find(h => h.code === 'FILLET_OVERFLOW_SUGGEST');
      assert.ok(filletHint, `expected FILLET_OVERFLOW_SUGGEST hint, got: ${JSON.stringify(filletRes.hints)}`);
      assert.equal(filletHint.line, 2);
      assert.ok(typeof filletRes.verdict.failureSignature === 'string' && filletRes.verdict.failureSignature.length > 0);

      // 1:1 compatibility with RepairLoopBudgetController
      const budget = new RepairLoopBudgetController({ defaultAutoRepairs: 1, maxAttempts: 3 });
      const a1 = budget.recordAttempt({
        strategyId: 'try_fillet_50',
        passed: filletRes.verdict.ok,
        failureSignature: filletRes.verdict.failureSignature ?? undefined,
      });
      assert.equal(a1.decision, 'retry_auto');
      const a2 = budget.recordAttempt({
        strategyId: 'try_fillet_50',
        passed: filletRes.verdict.ok,
        failureSignature: filletRes.verdict.failureSignature ?? undefined,
      });
      assert.equal(a2.decision, 'escalate_human_review');
      assert.equal(a2.escalationReason, 'repeated_failure_unresolved');

      // 6. Assembly clash -> ASSEMBLY_CLASH_AT_MATE + interferingPairs + minClearanceMm === 0
      const partA: StudioDoc = {
        ...emptyDoc(),
        nodes: [
          { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
          { kind: 'extrude', sketch: 0, height: 10 },
        ],
      };
      const clashDoc: StudioDoc = {
        ...emptyDoc(),
        instances: [
          { id: 'inst_a', name: 'A', doc: partA, position: [0, 0, 0], rotation: [0, 0, 0] },
          { id: 'inst_b', name: 'B', doc: partA, position: [10, 0, 0], rotation: [0, 0, 0] },
        ],
      };
      const clashRes = await evaluateSinglePass({ doc: clashDoc });
      assert.equal(clashRes.verdict.ok, false);
      assert.equal(clashRes.verdict.exitCode, 1);
      assert.equal(clashRes.verdict.interferingPairs.length, 1);
      assert.ok(Math.abs(clashRes.verdict.interferingPairs[0].overlapMm3 - 2000) < 1e-2);
      assert.equal(clashRes.verdict.minClearanceMm, 0);
      assert.ok(clashRes.hints.some(h => h.code === 'ASSEMBLY_CLASH_AT_MATE'));
      assert.match(clashRes.verdict.failureSignature ?? '', /ASSEMBLY_INTERFERENCE/);

      // 7. Hard requirement failure -> exitCode === 3
      const reqFailScript = [
        'const b = box({ w: 10, d: 10, h: 10 })',
        'requirements([{ id: "min_vol", source: "volume >= 50000", hard: true, check: { op: ">=", query: { fn: "volume" }, value: 50000 } }])',
      ].join('\n');
      const reqFailRes = await evaluateSinglePass({ source: reqFailScript });
      assert.equal(reqFailRes.verdict.ok, false);
      assert.equal(reqFailRes.verdict.exitCode, 3);
      assert.equal(reqFailRes.verdict.requirements.hardFail, true);
      assert.match(reqFailRes.verdict.failureSignature ?? '', /REQUIREMENT_FAILED/);

      // 8. CLI `barocss-cad eval <script> --json --no-warm` streams valid NDJSON
      const scriptFile = join(dir, 'plate.js');
      writeFileSync(scriptFile, 'const p = box({ w: 30, d: 20, h: 8 })\n', 'utf8');
      const stdoutLines: string[] = [];
      const origWrite = process.stdout.write.bind(process.stdout);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        stdoutLines.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
      }) as typeof process.stdout.write;
      let cliCode = -1;
      try {
        cliCode = await runCli(['eval', scriptFile, '--json', '--no-warm']);
      } finally {
        process.stdout.write = origWrite;
      }
      assert.equal(cliCode, 0);
      const ndjsonRecords = stdoutLines
        .join('')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as { kind: string; ok?: boolean; routedVia?: string });
      assert.equal(ndjsonRecords[0].kind, 'body');
      assert.equal(ndjsonRecords[ndjsonRecords.length - 1].kind, 'verdict');
      assert.equal(ndjsonRecords[ndjsonRecords.length - 1].ok, true);
      assert.equal(ndjsonRecords[ndjsonRecords.length - 1].routedVia, 'in-process');

      // 9. MCP `eval_script` tool: core-restricted, full-exposed, dryRun default & transactional commit
      assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
      assert.equal(CORE_MCP_TOOL_NAMES.has('eval_script'), false);
      const mcp = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full', loadEnvPlugins: false });
      try {
        const rev0 = mcp.getSessionState().revision;
        const dryEval = await mcp.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'eval_script', arguments: { source: 'const b = box({ w: 20, d: 20, h: 10 })' } },
        });
        const drySc = (dryEval?.result as { structuredContent: { ok: boolean; dryRun: boolean; applied: boolean; bodies: unknown[] } }).structuredContent;
        assert.equal(drySc.ok, true);
        assert.equal(drySc.dryRun, true);
        assert.equal(drySc.applied, false);
        assert.equal(drySc.bodies.length, 1);
        assert.equal(mcp.getSessionState().revision, rev0);

        const commitEval = await mcp.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'eval_script', arguments: { source: 'const b = box({ w: 20, d: 20, h: 10 })', dryRun: false } },
        });
        const commitSc = (commitEval?.result as { structuredContent: { ok: boolean; applied: boolean; revisionAfter: string } }).structuredContent;
        assert.equal(commitSc.ok, true);
        assert.equal(commitSc.applied, true);
        assert.notEqual(commitSc.revisionAfter, rev0);

        // Blocker #1 regression: allowAssembly: true MUST succeed on root doc (part omitted AND part: 'base')
        const asmRootDefault = await mcp.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'eval_script',
            arguments: {
              source: 'add_part({ name: "SubPart" })',
              allowAssembly: true,
              dryRun: false,
            },
          },
        });
        const asmRootRes = asmRootDefault?.result as { isError?: boolean; structuredContent: { ok: boolean; applied: boolean } };
        assert.notEqual(asmRootRes.isError, true, JSON.stringify(asmRootRes.structuredContent));
        assert.equal(asmRootRes.structuredContent.ok, true);
        assert.equal(asmRootRes.structuredContent.applied, true);

        const asmRootExplicitBase = await mcp.handleMessage({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'eval_script',
            arguments: {
              source: 'add_part({ name: "SubPart2" })',
              part: 'base',
              allowAssembly: true,
              dryRun: true,
            },
          },
        });
        assert.notEqual((asmRootExplicitBase?.result as { isError?: boolean }).isError, true);

        // allowAssembly: true on a non-base sub-part instance MUST be refused with ASSEMBLY_SCOPE_DISABLED
        const snapResp = await mcp.handleMessage({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'doc_save', arguments: { path: join(dir, 'asm-sub.bcad') } },
        });
        assert.notEqual((snapResp?.result as { isError?: boolean }).isError, true);
        const docJson = JSON.parse(readFileSync(join(dir, 'asm-sub.bcad'), 'utf8')) as { instances?: Array<{ id: string }> };
        const subId = docJson.instances?.[0]?.id;
        assert.ok(subId, 'expected created assembly instance id');
        const asmSubBlocked = await mcp.handleMessage({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: {
            name: 'eval_script',
            arguments: {
              source: 'add_part({ name: "Nested" })',
              part: subId,
              allowAssembly: true,
            },
          },
        });
        const asmSubRes = asmSubBlocked?.result as { isError: boolean; structuredContent: { refusal?: { code: string } } };
        assert.equal(asmSubRes.isError, true);
        assert.equal(asmSubRes.structuredContent.refusal?.code, 'ASSEMBLY_SCOPE_DISABLED');
      } finally {
        mcp.dispose();
      }

      // Blocker #2 regression: eval_script with paramCheck: 'off' strictly validates args, types, and prototype keys
      const mcpNoParamCheck = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full', paramCheck: 'off', loadEnvPlugins: false });
      try {
        for (const badArgs of [
          null,
          ['not-an-object'],
          'raw-string',
          JSON.parse('{"source":"box({w:10,d:10,h:10})","__proto__":{"polluted":true}}'),
          { source: 123 },
          { source: null },
          { source: 'box({w:10,d:10,h:10})', dryRun: 'false' },
          { source: 'box({w:10,d:10,h:10})', allowAssembly: 'true' },
          { source: 'box({w:10,d:10,h:10})', allowInterference: 1 },
          { source: 'box({w:10,d:10,h:10})', dryRun: Number.NaN },
        ]) {
          const resp = await mcpNoParamCheck.handleMessage({
            jsonrpc: '2.0',
            id: 20,
            method: 'tools/call',
            params: { name: 'eval_script', arguments: badArgs as Record<string, unknown> },
          });
          const res = resp?.result as { isError: boolean; structuredContent: { refusal?: { code: string } } };
          assert.equal(res.isError, true, `expected refusal for badArgs=${JSON.stringify(badArgs)}`);
          assert.equal(res.structuredContent.refusal?.code, 'INVALID_INPUT');
        }
      } finally {
        mcpNoParamCheck.dispose();
      }

      // 10. Adversarial fail-closed input guards (zero raw TypeError)
      await assert.rejects(() => evaluateSinglePass(null as unknown as Parameters<typeof evaluateSinglePass>[0]), /plain object/i);
      await assert.rejects(
        () => evaluateSinglePass(JSON.parse('{"source":"box({w:1,d:1,h:1})","__proto__":{"x":1}}')),
        /Forbidden prototype-polluting key/i,
      );
      await assert.rejects(
        () => evaluateSinglePass({ source: 'box({w:10,d:10,h:10})', exports: { step: 'bad\0.step' } }),
        /null byte/i,
      );
      await assert.rejects(
        () => evaluateSinglePass({ source: 'box({w:10,d:10,h:10})', allowAssembly: 'true' as unknown as boolean }),
        /allowAssembly.*boolean/i,
      );
      await assert.rejects(
        () => evaluateSinglePass({ source: 'box({w:10,d:10,h:10})', allowInterference: 1 as unknown as boolean }),
        /allowInterference.*boolean/i,
      );
      await assert.rejects(
        () => evaluateSinglePass({ source: 'box({w:10,d:10,h:10})', exports: { unknownTarget: 'x.step' } as unknown as Record<string, string> }),
        /Unknown export target key/i,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
