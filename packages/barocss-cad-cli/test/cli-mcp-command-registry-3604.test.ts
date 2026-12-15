import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CORE_MCP_TOOL_NAMES,
  STRUCTURED_MCP_TOOLS,
  createMcpDispatcher,
  measureToolExposureSavings,
  runCli,
} from '../src/index.ts';

async function captureCli(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await runCli(argv);
    return { code, stdout, stderr };
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
}

async function callTool(
  dispatcher: Awaited<ReturnType<typeof createMcpDispatcher>>,
  id: number,
  name: string,
  args: Record<string, unknown> = {},
) {
  const resp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.ok(resp && resp.result, `expected tool result for ${name}`);
  return resp.result as {
    isError: boolean;
    content: Array<{ type: string; text: string }>;
    structuredContent: Record<string, unknown>;
  };
}

test('#3604 CLI run-script creates a filleted part and exports STEP from one JSON script, and export-command-script round-trips it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-cmd-script-'));
  try {
    const scriptPath = join(dir, 'bracket.script.json');
    const outStep = join(dir, 'bracket.step');
    const outBcad = join(dir, 'bracket.bcad');
    const exportedScriptPath = join(dir, 'bracket.exported.json');

    const script = {
      schema: 'barocss-cad-command-script',
      schemaVersion: 1,
      name: 'cli-test-bracket',
      commands: [
        { id: 'doc.new', params: { units: 'mm' } },
        { id: 'sketch.rectangle', params: { min: [0, 0], max: [50, 30] } },
        { id: 'extrude', params: { sketch: 0, height: 15 } },
        { id: 'fillet', params: { edges: ['n1.side0|n1.side1'], radius: 3 } },
        { id: 'export.step', params: { name: 'cli-test-bracket', out: outStep } },
      ],
    };
    writeFileSync(scriptPath, JSON.stringify(script, null, 2), 'utf8');

    // 1. CLI run-script produces .step and .bcad
    const exitRun = await runCli(['run-script', scriptPath, '-o', outBcad]);
    assert.equal(exitRun, 0);
    assert.equal(existsSync(outStep), true);
    assert.equal(existsSync(outBcad), true);
    const stepText = readFileSync(outStep, 'utf8');
    assert.ok(stepText.includes('ISO-10303-21;'));
    assert.ok(stepText.includes('END-ISO-10303-21;'));

    // 2. CLI export-command-script reverse-exports .bcad to JSON command script
    const exitExport = await runCli(['export-command-script', outBcad, '--out', exportedScriptPath]);
    assert.equal(exitExport, 0);
    assert.equal(existsSync(exportedScriptPath), true);
    const exportedJson = JSON.parse(readFileSync(exportedScriptPath, 'utf8'));
    assert.equal(exportedJson.schemaVersion, 1);
    assert.ok(Array.isArray(exportedJson.commands) && exportedJson.commands.length >= 4);

    // 3. Replaying exported script via CLI succeeds cleanly
    const exitReplay = await runCli(['run-script', exportedScriptPath, '--dry-run']);
    assert.equal(exitReplay, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3604 MCP exposes list_registered_commands, run_command_script, and export_command_script in full tier with typo suggestions & core budget preserved', async () => {
  // Core 10-tool budget must remain strictly unchanged
  const metrics = measureToolExposureSavings(STRUCTURED_MCP_TOOLS);
  assert.equal(metrics.core.toolCount, 10);
  assert.equal(CORE_MCP_TOOL_NAMES.has('run_command_script'), false);
  assert.equal(CORE_MCP_TOOL_NAMES.has('export_command_script'), false);
  assert.equal(CORE_MCP_TOOL_NAMES.has('list_registered_commands'), false);
  assert.ok(metrics.reductionPercent >= 50);

  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-cmd-script-'));
  const dispatcher = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full', paramCheck: 'strict' });
  try {
    // 1. list_registered_commands discovers CadCommandRegistry catalog
    const listRes = await callTool(dispatcher, 1, 'list_registered_commands', {});
    assert.equal(listRes.isError, false);
    assert.ok((listRes.structuredContent.commandCount as number) >= 18);

    // 2. run_command_script executes Part -> STEP through CadCommandRegistry
    const outStep = join(dir, 'mcp-part.step');
    const runRes = await callTool(dispatcher, 2, 'run_command_script', {
      script: {
        schema: 'barocss-cad-command-script',
        schemaVersion: 1,
        commands: [
          { id: 'doc.new', params: { units: 'mm' } },
          { id: 'sketch.rectangle', params: { min: [0, 0], max: [40, 20] } },
          { id: 'extrude', params: { sketch: 0, height: 10 } },
          { id: 'export.step', params: { name: 'mcp-part', out: outStep } },
        ],
      },
    });
    assert.equal(runRes.isError, false, JSON.stringify(runRes.structuredContent));
    assert.equal(runRes.structuredContent.volumeMm3, 8000);
    assert.equal(existsSync(outStep), true);
    assert.ok(readFileSync(outStep, 'utf8').includes('ISO-10303-21;'));

    // 3. export_command_script reverse-exports session doc
    const expRes = await callTool(dispatcher, 3, 'export_command_script', {
      name: 'mcp-roundtrip',
    });
    assert.equal(expRes.isError, false, JSON.stringify(expRes.structuredContent));
    assert.equal(expRes.structuredContent.schemaVersion, 1);
    assert.ok((expRes.structuredContent.commandCount as number) >= 3);

    // 4. Typo suggestion (`operaton` -> `operation`) surfaced on refusal with atomic rollback
    const revBefore = dispatcher.getSessionState().revision;
    const typoRes = await callTool(dispatcher, 4, 'run_command_script', {
      script: {
        schema: 'barocss-cad-command-script',
        schemaVersion: 1,
        commands: [
          { id: 'sketch.rectangle', params: { min: [0, 0], max: [10, 10] } },
          { id: 'extrude', params: { height: 5, operaton: 'union' } },
        ],
      },
    });
    assert.equal(typoRes.isError, true);
    const refusal = typoRes.structuredContent.refusal as { code: string; message: string };
    assert.equal(refusal.code, 'INVALID_PARAMS');
    assert.match(refusal.message, /Did you mean "operation"\?/);
    assert.equal(dispatcher.getSessionState().revision, revBefore);
  } finally {
    dispatcher.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#4065: Code-CAD DSL MCP tools (doc_to_codecad, codecad_to_doc, codecad_diff) lossless round-trip, line/column syntax refusal, sandbox & full-tier gating', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-codecad-mcp-'));
  const outsideFile = join(tmpdir(), `outside-codecad-${Date.now()}.codecad`);
  const dispatcher = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full' });
  const coreDispatcher = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'core' });
  try {
    // 1. New Code-CAD tools live strictly in 'full' tier (CORE_MCP_TOOL_NAMES stays 10)
    const coreToolsResp = await coreDispatcher.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const coreNames = ((coreToolsResp?.result as { tools: Array<{ name: string }> }).tools).map(t => t.name);
    assert.equal(coreNames.length, 10, 'core tier must remain strictly 10 tools');
    assert.equal(coreNames.includes('doc_to_codecad'), false);
    assert.equal(coreNames.includes('codecad_to_doc'), false);
    assert.equal(coreNames.includes('codecad_diff'), false);

    // 2. Compile parametric Code-CAD DSL (with symbolic expressions, hole & fillet) into session via codecad_to_doc
    const initialDsl = [
      '// BaroCSS Code-CAD v1 (units: mm)',
      'param width = 80',
      'param depth = 50',
      'param thickness = 10',
      'param hole_r = 5',
      'param cx = width / 2',
      'param cy = depth / 2',
      '',
      'const base_sk = sketch.rectangle({ min: [0, 0], max: [width, depth] })',
      'const plate = extrude(base_sk, { height: thickness })',
      'const drilled = hole(plate, { center: [40, 25], radius: hole_r })',
      'const finished = fillet(drilled, { edges: ["n1.side0|n1.top"], radius: 2 })',
      '',
      'export main = finished',
      '',
    ].join('\n');

    const saveBcad = join(dir, 'bracket.bcad');
    const applyRes = await callTool(dispatcher, 10, 'codecad_to_doc', {
      source: initialDsl,
      check: true,
      savePath: saveBcad,
    });
    assert.equal(applyRes.isError, false, JSON.stringify(applyRes.structuredContent));
    assert.equal(applyRes.structuredContent.applied, true);
    assert.equal(applyRes.structuredContent.parameterCount, 6);
    assert.equal(applyRes.structuredContent.nodeCount, 4);
    assert.equal(applyRes.structuredContent.outputCount, 1);
    assert.equal(existsSync(saveBcad), true);
    const checkReport = applyRes.structuredContent.check as { ok: boolean; exitCode: number };
    assert.equal(checkReport.ok, true, JSON.stringify(checkReport));
    assert.equal(checkReport.exitCode, 0);

    // 3. Export back via doc_to_codecad -> lossless round-trip (codecad_diff reports identical: true)
    const outCodeCad = join(dir, 'bracket.codecad');
    const toDslRes = await callTool(dispatcher, 11, 'doc_to_codecad', {
      out: outCodeCad,
      includeInline: true,
    });
    assert.equal(toDslRes.isError, false, JSON.stringify(toDslRes.structuredContent));
    assert.equal(toDslRes.structuredContent.extension, '.codecad');
    assert.equal(existsSync(outCodeCad), true);
    const emittedCode = toDslRes.structuredContent.code as string;
    assert.ok(emittedCode.includes('param width = 80'));
    assert.ok(emittedCode.includes('param cx = width / 2'));
    assert.ok(emittedCode.includes('export main = finished'));

    const roundTripDiff = await callTool(dispatcher, 12, 'codecad_diff', {
      sourceB: emittedCode,
    });
    assert.equal(roundTripDiff.isError, false, JSON.stringify(roundTripDiff.structuredContent));
    assert.equal(roundTripDiff.structuredContent.identical, true, JSON.stringify(roundTripDiff.structuredContent));

    // 4. Modify DSL (width 80 -> 100), preview diff via codecad_diff, dryRun via codecad_to_doc, then apply!
    const editedDsl = emittedCode.replace('param width = 80', 'param width = 100');
    const editDiff = await callTool(dispatcher, 13, 'codecad_diff', {
      sourceB: editedDsl,
    });
    assert.equal(editDiff.isError, false, JSON.stringify(editDiff.structuredContent));
    assert.equal(editDiff.structuredContent.identical, false);
    const changedParams = editDiff.structuredContent.changedParameters as Array<{ name: string; before: number; after: number }>;
    assert.ok(changedParams.some(p => p.name === 'width' && p.before === 80 && p.after === 100));
    assert.ok(changedParams.some(p => p.name === 'cx' && p.before === 40 && p.after === 50));
    assert.ok(typeof editDiff.structuredContent.unifiedDiff === 'string' && editDiff.structuredContent.unifiedDiff.includes('+ param width = 100'));

    const revBeforeEdit = dispatcher.getSessionState().revision;
    const dryRes = await callTool(dispatcher, 14, 'codecad_to_doc', {
      source: editedDsl,
      dryRun: true,
    });
    assert.equal(dryRes.isError, false);
    assert.equal(dryRes.structuredContent.applied, false);
    assert.equal(dryRes.structuredContent.dryRun, true);
    assert.equal(dispatcher.getSessionState().revision, revBeforeEdit, 'dryRun must not mutate active session');

    const applyEdit = await callTool(dispatcher, 15, 'codecad_to_doc', {
      source: editedDsl,
      expectedRevision: revBeforeEdit,
      check: true,
    });
    assert.equal(applyEdit.isError, false, JSON.stringify(applyEdit.structuredContent));
    assert.equal(applyEdit.structuredContent.applied, true);
    assert.notEqual(dispatcher.getSessionState().revision, revBeforeEdit);

    // 5. Syntax error returns structured CODECAD_SYNTAX_ERROR with exact { line, column } without mutating session
    const revBeforeBad = dispatcher.getSessionState().revision;
    const badDsl = 'param width = 80\nconst sk = sketch.rectangle({ min: [0, 0], max: [width, 40] })\nconst bad = unknownBuilder(sk, { height: 10 })\n';
    const badRes = await callTool(dispatcher, 16, 'codecad_to_doc', { source: badDsl });
    assert.equal(badRes.isError, true);
    const synRefusal = badRes.structuredContent.refusal as { code: string; details?: { line?: number; column?: number } };
    assert.equal(synRefusal.code, 'CODECAD_SYNTAX_ERROR');
    assert.equal(synRefusal.details?.line, 3);
    assert.ok(typeof synRefusal.details?.column === 'number' && synRefusal.details.column >= 1);
    assert.equal(dispatcher.getSessionState().revision, revBeforeBad, 'syntax error must never mutate active session');

    // 6. Prototype-pollution key in DSL is refused with CODECAD_SYNTAX_ERROR + line/column
    const protoRes = await callTool(dispatcher, 17, 'codecad_to_doc', {
      source: 'param __proto__ = 1\n',
    });
    assert.equal(protoRes.isError, true);
    assert.equal((protoRes.structuredContent.refusal as { code: string }).code, 'CODECAD_SYNTAX_ERROR');

    // 6b. #4064: Unsupported header version (v2) and unit (in) return structured typed refusals with exact line/column
    const v2Res = await callTool(dispatcher, 21, 'codecad_to_doc', {
      source: '// BaroCSS Code-CAD v2 (units: mm)\nparam w = 10\n',
    });
    assert.equal(v2Res.isError, true);
    const v2Refusal = v2Res.structuredContent.refusal as { code: string; details?: { line?: number; version?: string } };
    assert.equal(v2Refusal.code, 'CODECAD_UNSUPPORTED_VERSION');
    assert.equal(v2Refusal.details?.line, 1);
    assert.equal(v2Refusal.details?.version, '2');

    const unitRes = await callTool(dispatcher, 22, 'codecad_to_doc', {
      source: '// BaroCSS Code-CAD v1 (units: in)\nparam w = 10\n',
    });
    assert.equal(unitRes.isError, true);
    const unitRefusal = unitRes.structuredContent.refusal as { code: string; details?: { line?: number; unit?: string } };
    assert.equal(unitRefusal.code, 'CODECAD_UNSUPPORTED_UNIT');
    assert.equal(unitRefusal.details?.line, 1);
    assert.equal(unitRefusal.details?.unit, 'in');

    // 7. Failed check: true refuses with CHECK_FAILED without mutating session
    const revBeforeBroken = dispatcher.getSessionState().revision;
    const brokenBrepDsl = [
      'const sk = sketch.rectangle({ min: [0, 0], max: [20, 20] })',
      'const b = extrude(sk, { height: 10 })',
      'const bad = fillet(b, { edges: [], radius: 2 })',
      'export main = bad',
    ].join('\n');
    const checkFailRes = await callTool(dispatcher, 18, 'codecad_to_doc', {
      source: brokenBrepDsl,
      check: true,
    });
    assert.equal(checkFailRes.isError, true);
    const checkFailRefusal = checkFailRes.structuredContent.refusal as { code: string; details?: { check?: { ok: boolean } } };
    assert.equal(checkFailRefusal.code, 'CHECK_FAILED');
    assert.equal(checkFailRefusal.details?.check?.ok, false);
    assert.equal(dispatcher.getSessionState().revision, revBeforeBroken, 'failed check: true must not mutate active session');

    // 8. Directory path passed to codecad_to_doc / codecad_diff returns clean VALUE refusal (no EISDIR)
    const dirPathRes = await callTool(dispatcher, 19, 'codecad_to_doc', { path: '.' });
    assert.equal(dirPathRes.isError, true);
    assert.equal((dirPathRes.structuredContent.refusal as { code: string }).code, 'VALUE');

    // 9. Workspace sandbox blocks escaping path in doc_to_codecad / codecad_to_doc
    const escapeRes = await callTool(dispatcher, 20, 'doc_to_codecad', { out: outsideFile });
    assert.equal(escapeRes.isError, true);
    assert.equal((escapeRes.structuredContent.refusal as { code: string }).code, 'FILE_SCOPE_DENIED');
  } finally {
    dispatcher.dispose();
    coreDispatcher.dispose();
    rmSync(dir, { recursive: true, force: true });
    if (existsSync(outsideFile)) rmSync(outsideFile, { force: true });
  }
});

test('#4065: CLI export-codecad & import-codecad round-trip, diff against --base & structured syntax error exit code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-codecad-cli-'));
  try {
    const codeCadIn = join(dir, 'part.codecad');
    const bcadOut = join(dir, 'part.bcad');
    const codeCadReexport = join(dir, 'part-reexport.codecad');
    const badCodeCad = join(dir, 'broken.codecad');

    const dsl = [
      'param w = 60',
      'param h = 30',
      'param t = 8',
      'const sk = sketch.rectangle({ min: [0, 0], max: [w, h] })',
      'const body = extrude(sk, { height: t })',
      'export main = body',
      '',
    ].join('\n');
    writeFileSync(codeCadIn, dsl, 'utf8');

    // 1. import-codecad -> Safe-Save .bcad with --check
    const imp = await captureCli(['import-codecad', codeCadIn, '-o', bcadOut, '--check']);
    assert.equal(imp.code, 0, imp.stdout);
    const impJson = JSON.parse(imp.stdout) as { ok: boolean; out: string; check: { ok: boolean; exitCode: number } };
    assert.equal(impJson.ok, true, imp.stdout);
    assert.equal(existsSync(bcadOut), true);
    assert.equal(impJson.check.ok, true, JSON.stringify(impJson.check));

    // 2. export-codecad -> .codecad file
    const exp = await captureCli(['export-codecad', bcadOut, '--out', codeCadReexport]);
    assert.equal(exp.code, 0, exp.stdout);
    const expJson = JSON.parse(exp.stdout) as { ok: boolean; extension: string; out: string; parameterCount: number };
    assert.equal(expJson.ok, true);
    assert.equal(expJson.extension, '.codecad');
    assert.equal(expJson.parameterCount, 3);
    assert.equal(existsSync(codeCadReexport), true);

    // 3. Re-import exported .codecad with --base & --dry-run -> identical diff (0 drift)
    const verifyRt = await captureCli(['import-codecad', codeCadReexport, '--base', bcadOut, '--dry-run']);
    assert.equal(verifyRt.code, 0, verifyRt.stdout);
    const rtJson = JSON.parse(verifyRt.stdout) as { ok: boolean; dryRun: boolean; diff: { identical: boolean } };
    assert.equal(rtJson.ok, true);
    assert.equal(rtJson.dryRun, true);
    assert.equal(rtJson.diff.identical, true, JSON.stringify(rtJson.diff));

    // 4. Syntax error in CLI import-codecad exits 1 with line/column diagnostics
    writeFileSync(badCodeCad, 'param w = 60\nconst x = extrude(sk, )\n', 'utf8');
    const badImp = await captureCli(['import-codecad', badCodeCad, '--dry-run']);
    assert.equal(badImp.code, 1);
    const badJson = JSON.parse(badImp.stdout) as { ok: boolean; refusal: { code: string; details: { line: number; column: number } } };
    assert.equal(badJson.ok, false);
    assert.equal(badJson.refusal.code, 'CODECAD_SYNTAX_ERROR');
    assert.equal(badJson.refusal.details.line, 2);
    assert.ok(badJson.refusal.details.column >= 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#4119: CLI & MCP Code-CAD surfaces preserve render/bodies/configurations losslessly and expose omit/refuse/drop diagnostics', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-codecad-meta-4119-'));
  const dispatcher = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full' });
  try {
    // 1. Seed a .bcad document with render, bodies, configurations, and drawing via meta({...})
    const richSource = [
      '// BaroCSS Code-CAD v1 (units: mm)',
      'param w = 60',
      'param h = 15',
      'const sk = sketch.rectangle({ min: [0, 0], max: [w, 30] })',
      'const body = extrude(sk, { height: h })',
      'export main = body',
      'meta({ "bodies": { "main": { "color": "#38bdf8", "roughness": 0.2 } }, "configurations": { "std": { "w": 60 }, "long": { "w": 100 } }, "drawing": { "title": "Plate" }, "render": { "preset": "studio" } })',
      '',
    ].join('\n');

    const applyRes = await callTool(dispatcher, 30, 'codecad_to_doc', {
      source: richSource,
      savePath: 'styled.bcad',
      check: true,
    });
    assert.notEqual(applyRes.isError, true, JSON.stringify(applyRes.structuredContent));
    assert.deepEqual(applyRes.structuredContent.documentFields, ['bodies', 'configurations', 'drawing', 'render']);
    assert.deepEqual(applyRes.structuredContent.droppedDocumentFields, []);
    assert.deepEqual(applyRes.structuredContent.warnings, []);

    // 2. MCP doc_to_codecad default `preserve` mode round-trips all 4 document fields losslessly
    const expPreserve = await callTool(dispatcher, 31, 'doc_to_codecad', {});
    assert.notEqual(expPreserve.isError, true);
    assert.equal(expPreserve.structuredContent.documentFieldsMode, 'preserve');
    assert.deepEqual(expPreserve.structuredContent.preservedDocumentFields, ['bodies', 'configurations', 'drawing', 'render']);
    assert.deepEqual(expPreserve.structuredContent.omittedDocumentFields, []);
    assert.deepEqual(expPreserve.structuredContent.warnings, []);
    assert.ok(String(expPreserve.structuredContent.code).includes('meta({'));

    // 3. MCP doc_to_codecad `omit` mode explicitly warns and lists omitted fields
    const expOmit = await callTool(dispatcher, 32, 'doc_to_codecad', { documentFields: 'omit' });
    assert.notEqual(expOmit.isError, true);
    assert.equal(expOmit.structuredContent.documentFieldsMode, 'omit');
    assert.deepEqual(expOmit.structuredContent.preservedDocumentFields, []);
    assert.deepEqual(expOmit.structuredContent.omittedDocumentFields, ['bodies', 'configurations', 'drawing', 'render']);
    assert.equal((expOmit.structuredContent.warnings as string[]).length, 1);
    assert.equal(String(expOmit.structuredContent.code).includes('meta('), false);

    // 4. MCP doc_to_codecad `refuse` mode refuses cleanly with CODECAD_UNSUPPORTED_DOC_FIELDS
    const expRefuse = await callTool(dispatcher, 33, 'doc_to_codecad', { documentFields: 'refuse' });
    assert.equal(expRefuse.isError, true);
    const refuseErr = expRefuse.structuredContent.refusal as { code: string; details?: { fields?: string[] } };
    assert.equal(refuseErr.code, 'CODECAD_UNSUPPORTED_DOC_FIELDS');
    assert.deepEqual(refuseErr.details?.fields, ['bodies', 'configurations', 'drawing', 'render']);

    // 5. Partial edit without meta({...}): preserveMetadata=true retains all 4 fields; preserveMetadata=false warns with droppedDocumentFields
    const timelineOnlyEdit = String(expOmit.structuredContent.code).replace('param w = 60', 'param w = 80');
    const keepMetaDry = await callTool(dispatcher, 34, 'codecad_to_doc', {
      source: timelineOnlyEdit,
      preserveMetadata: true,
      dryRun: true,
    });
    assert.notEqual(keepMetaDry.isError, true);
    assert.deepEqual(keepMetaDry.structuredContent.droppedDocumentFields, []);
    assert.deepEqual(keepMetaDry.structuredContent.warnings, []);
    assert.deepEqual((keepMetaDry.structuredContent.diff as { removedDocumentFields: string[] }).removedDocumentFields, []);

    const dropMetaDry = await callTool(dispatcher, 35, 'codecad_to_doc', {
      source: timelineOnlyEdit,
      preserveMetadata: false,
      dryRun: true,
    });
    assert.notEqual(dropMetaDry.isError, true);
    assert.deepEqual(dropMetaDry.structuredContent.droppedDocumentFields, ['bodies', 'configurations', 'drawing', 'render']);
    assert.equal((dropMetaDry.structuredContent.warnings as string[]).length, 1);

    // 6. CLI export-codecad (`preserve`, `omit`, `refuse`) + import-codecad round-trip on saved styled.bcad
    const styledBcad = join(dir, 'styled.bcad');
    const cliPreserve = await captureCli(['export-codecad', styledBcad]);
    assert.equal(cliPreserve.code, 0, cliPreserve.stdout);
    const cliPreserveJson = JSON.parse(cliPreserve.stdout) as { preservedDocumentFields: string[]; warnings: string[]; code: string };
    assert.deepEqual(cliPreserveJson.preservedDocumentFields, ['bodies', 'configurations', 'drawing', 'render']);
    assert.deepEqual(cliPreserveJson.warnings, []);
    assert.ok(cliPreserveJson.code.includes('meta({'));

    const cliOmit = await captureCli(['export-codecad', styledBcad, '--document-fields', 'omit']);
    assert.equal(cliOmit.code, 0, cliOmit.stdout);
    const cliOmitJson = JSON.parse(cliOmit.stdout) as { omittedDocumentFields: string[]; warnings: string[] };
    assert.deepEqual(cliOmitJson.omittedDocumentFields, ['bodies', 'configurations', 'drawing', 'render']);
    assert.equal(cliOmitJson.warnings.length, 1);

    const cliRefuse = await captureCli(['export-codecad', styledBcad, '--document-fields', 'refuse']);
    assert.equal(cliRefuse.code, 1);
    const cliRefuseJson = JSON.parse(cliRefuse.stdout) as { ok: boolean; refusal: { code: string } };
    assert.equal(cliRefuseJson.ok, false);
    assert.equal(cliRefuseJson.refusal.code, 'CODECAD_UNSUPPORTED_DOC_FIELDS');
  } finally {
    dispatcher.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
