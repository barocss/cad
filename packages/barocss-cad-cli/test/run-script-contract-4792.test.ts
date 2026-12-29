import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  CORE_MCP_TOOL_NAMES,
  DEFAULT_RUN_SCRIPT_LIMITS,
  STRUCTURED_MCP_TOOLS,
  buildCommandsSchemas,
  checkRunScriptBudget,
  createMcpDispatcher,
  isReadOnlyScriptQuery,
  isRunScriptExposed,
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
});
