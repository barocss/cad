import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CORE_MCP_TOOL_NAMES,
  STRUCTURED_MCP_TOOLS,
  createMcpDispatcher,
  measureToolExposureSavings,
} from '../src/index.ts';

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

test('#3606: default MCP toolExposure="core" exposes 10 core tools with >50% token reduction vs "full"', async () => {
  const metrics = measureToolExposureSavings(STRUCTURED_MCP_TOOLS);
  assert.equal(metrics.core.toolCount, CORE_MCP_TOOL_NAMES.size);
  assert.equal(metrics.core.toolCount, 10);
  assert.ok(metrics.full.toolCount >= 30, `expected >=30 full tools, got ${metrics.full.toolCount}`);
  assert.ok(
    metrics.core.estimatedTokens < metrics.full.estimatedTokens,
    `core tokens (${metrics.core.estimatedTokens}) must be strictly lower than full (${metrics.full.estimatedTokens})`,
  );
  assert.ok(
    metrics.reductionPercent >= 50,
    `expected >=50% token reduction in core mode, got ${metrics.reductionPercent}% (${metrics.core.estimatedTokens} vs ${metrics.full.estimatedTokens} tokens)`,
  );

  const coreMcp = await createMcpDispatcher();
  try {
    const coreList = await coreMcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const coreTools = ((coreList?.result as { tools: Array<{ name: string }> }).tools);
    assert.equal(coreTools.length, 10);
    assert.deepEqual(
      new Set(coreTools.map(t => t.name)),
      CORE_MCP_TOOL_NAMES,
    );

    // Explicit tier: 'full' override on tools/list returns entire catalog
    const fullOverride = await coreMcp.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: { tier: 'full' },
    });
    const fullTools = ((fullOverride?.result as { tools: Array<{ name: string }> }).tools);
    assert.equal(fullTools.length, STRUCTURED_MCP_TOOLS.length);
  } finally {
    coreMcp.dispose();
  }

  const fullMcp = await createMcpDispatcher({ toolExposure: 'full' });
  try {
    const fullList = await fullMcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const tools = ((fullList?.result as { tools: Array<{ name: string }> }).tools);
    assert.equal(tools.length, STRUCTURED_MCP_TOOLS.length);
  } finally {
    fullMcp.dispose();
  }
});

test('#3606: file scope sandbox blocks outside paths, "..", hidden files (.env/.git), and symlink escapes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'barocss-mcp-scope-3606-'));
  const allowedDir = join(root, 'workspace');
  const outsideDir = join(root, 'outside-secrets');
  mkdirSync(allowedDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(join(allowedDir, '.git'), { recursive: true });

  const outsideSecret = join(outsideDir, 'secret.bcad');
  writeFileSync(outsideSecret, '{}', 'utf8');
  writeFileSync(join(allowedDir, '.env'), 'SECRET=1', 'utf8');
  writeFileSync(join(allowedDir, '.git', 'config'), '[core]', 'utf8');

  // Create both a file symlink and a directory symlink escaping allowedDir!
  const fileSymlink = join(allowedDir, 'escape-file.bcad');
  const dirSymlink = join(allowedDir, 'escape-dir');
  symlinkSync(outsideSecret, fileSymlink);
  symlinkSync(outsideDir, dirSymlink);

  const mcp = await createMcpDispatcher({
    allowedDirs: [allowedDir],
    workspaceDir: allowedDir,
    toolExposure: 'full',
  });

  try {
    // 1. Inside allowedDir succeeds
    const validPath = join(allowedDir, 'part.bcad');
    const created = await callTool(mcp, 1, 'doc_create', { path: validPath, overwrite: true });
    assert.equal(created.isError, false);

    // 2. Outside allowedDir rejected
    const outsideOpen = await callTool(mcp, 2, 'doc_open', { path: outsideSecret });
    assert.equal(outsideOpen.isError, true);
    assert.equal((outsideOpen.structuredContent.refusal as { code: string }).code, 'FILE_SCOPE_DENIED');

    // 3. Raw ".." traversal rejected
    const traversal = await callTool(mcp, 3, 'doc_open', { path: '../outside-secrets/secret.bcad' });
    assert.equal(traversal.isError, true);
    assert.equal((traversal.structuredContent.refusal as { code: string }).code, 'FILE_SCOPE_DENIED');

    // 4. Hidden files (.env, .git/config) rejected
    const hiddenEnv = await callTool(mcp, 4, 'doc_open', { path: join(allowedDir, '.env') });
    assert.equal(hiddenEnv.isError, true);
    assert.equal((hiddenEnv.structuredContent.refusal as { code: string }).code, 'HIDDEN_PATH_DENIED');

    const hiddenGit = await callTool(mcp, 5, 'doc_open', { path: join(allowedDir, '.git', 'config') });
    assert.equal(hiddenGit.isError, true);
    assert.equal((hiddenGit.structuredContent.refusal as { code: string }).code, 'HIDDEN_PATH_DENIED');

    // 5. File symlink escape rejected
    const symlinkRead = await callTool(mcp, 6, 'doc_open', { path: fileSymlink });
    assert.equal(symlinkRead.isError, true);
    assert.equal((symlinkRead.structuredContent.refusal as { code: string }).code, 'SYMLINK_ESCAPE_DENIED');

    // 6. Directory symlink escape on NEW file write (export_step / doc_create) rejected!
    const symlinkWrite = await callTool(mcp, 7, 'doc_create', { path: join(dirSymlink, 'pwned.bcad') });
    assert.equal(symlinkWrite.isError, true);
    assert.equal((symlinkWrite.structuredContent.refusal as { code: string }).code, 'SYMLINK_ESCAPE_DENIED');

    // 7. Hidden files are excluded from workspace_list
    writeFileSync(join(allowedDir, '.hidden.bcad'), '{}', 'utf8');
    const listed = await callTool(mcp, 8, 'workspace_list', { dir: allowedDir });
    assert.equal(listed.isError, false);
    const names = (listed.structuredContent.files as Array<{ name: string }>).map(f => f.name);
    assert.ok(names.includes('part.bcad'));
    assert.equal(names.includes('.hidden.bcad'), false);
  } finally {
    mcp.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test('#3606: --param-check strict refuses typo parameters with Levenshtein suggestions; warn attaches paramWarnings; off skips', async () => {
  // 1. Strict mode
  const strictMcp = await createMcpDispatcher({ paramCheck: 'strict' });
  try {
    const badTypo = await callTool(strictMcp, 1, 'doc_create', { unitz: 'mm' });
    assert.equal(badTypo.isError, true);
    const refusal = badTypo.structuredContent.refusal as { code: string; message: string; details: { issues: Array<{ suggestion?: string }> } };
    assert.equal(refusal.code, 'INVALID_PARAMS');
    assert.match(refusal.message, /Did you mean "units"\?/);
    assert.equal(refusal.details.issues[0].suggestion, 'units');

    const badParamSet = await callTool(strictMcp, 2, 'parameter_set', { naem: 'width', value: 40 });
    assert.equal(badParamSet.isError, true);
    const refusal2 = badParamSet.structuredContent.refusal as { code: string; message: string };
    assert.equal(refusal2.code, 'INVALID_PARAMS');
    assert.match(refusal2.message, /Did you mean "name"\?/);
  } finally {
    strictMcp.dispose();
  }

  // 2. Warn mode executes valid work and surfaces paramWarnings
  const warnMcp = await createMcpDispatcher({ paramCheck: 'warn' });
  try {
    const warned = await callTool(warnMcp, 1, 'doc_create', { unitz: 'mm' });
    assert.equal(warned.isError, false);
    const warnings = warned.structuredContent.paramWarnings as string[];
    assert.ok(Array.isArray(warnings) && warnings.length === 1);
    assert.match(warnings[0], /Did you mean "units"\?/);
  } finally {
    warnMcp.dispose();
  }

  // 3. Off mode skips pre-check without warnings
  const offMcp = await createMcpDispatcher({ paramCheck: 'off' });
  try {
    const offRes = await callTool(offMcp, 1, 'doc_create', { unitz: 'mm' });
    assert.equal(offRes.isError, false);
    assert.equal(offRes.structuredContent.paramWarnings, undefined);
  } finally {
    offMcp.dispose();
  }
});

test('#3606: --compact mode summarizes verbose snapshot payloads while preserving core geometry metrics', async () => {
  const fullMcp = await createMcpDispatcher({ compact: false });
  const compactMcp = await createMcpDispatcher({ compact: true });

  const boxFeatures = [
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { kind: 'extrude', sketch: 0, height: 15 },
    { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.side1', 'n1.side1|n1.side2', 'n1.side2|n1.side3', 'n1.side0|n1.side3'], radius: 2 },
  ];

  try {
    const addFull = await callTool(fullMcp, 1, 'feature_add', { features: boxFeatures });
    assert.equal(addFull.isError, false);
    const addCompact = await callTool(compactMcp, 1, 'feature_add', { features: boxFeatures });
    assert.equal(addCompact.isError, false);

    const snapFull = await callTool(fullMcp, 2, 'export_snapshot', {});
    const snapCompact = await callTool(compactMcp, 2, 'export_snapshot', {});
    assert.equal(snapFull.isError, false);
    assert.equal(snapCompact.isError, false);

    const fullBytes = Buffer.byteLength(snapFull.content[0].text, 'utf8');
    const compactBytes = Buffer.byteLength(snapCompact.content[0].text, 'utf8');
    assert.ok(
      compactBytes < fullBytes,
      `expected compact snapshot (${compactBytes}B) to be strictly smaller than full snapshot (${fullBytes}B)`,
    );
    assert.equal(snapCompact.structuredContent.ok, true);
    assert.equal(snapCompact.structuredContent.compact, true);
    const fullDoc = snapFull.structuredContent.document as { revision: string };
    const compactDoc = snapCompact.structuredContent.document as { revision: string };
    assert.equal(compactDoc.revision, fullDoc.revision);
  } finally {
    fullMcp.dispose();
    compactMcp.dispose();
  }
});

test('#3606: atomic batch commits multi-step sequences on success and rolls back doc + disk completely on mid-batch failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'barocss-mcp-batch-3606-'));
  const docPath = join(root, 'bracket.bcad');
  const mcp = await createMcpDispatcher({
    allowedDirs: [root],
    workspaceDir: root,
    paramCheck: 'strict',
  });

  try {
    // 1. Atomic success batch: create doc -> set parameter -> add box -> check
    const okBatch = await callTool(mcp, 1, 'batch', {
      steps: [
        { id: 's0', tool: 'doc_create', arguments: { path: docPath, overwrite: true } },
        { id: 's1', tool: 'parameter_set', arguments: { name: 'boxH', value: 12 } },
        {
          id: 's2',
          tool: 'feature_add',
          arguments: {
            features: [
              { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
              { kind: 'extrude', sketch: 0, height: 12 },
            ],
          },
        },
        { id: 's3', tool: 'check', arguments: {} },
      ],
    });
    assert.equal(okBatch.isError, false);
    assert.equal(okBatch.structuredContent.committed, true);
    assert.equal(okBatch.structuredContent.rolledBack, false);
    assert.equal(okBatch.structuredContent.completedCount, 4);

    const revAfterCommit = mcp.getSessionState().revision;
    const diskBytesBeforeFailure = readFileSync(docPath, 'utf8');

    // 2. Mid-batch failure: step 0 mutates parameter `boxH` -> step 1 fails on nonexistent feature -> MUST ROLL BACK!
    const failBatch = await callTool(mcp, 2, 'batch', {
      steps: [
        { id: 'mut-param', tool: 'parameter_set', arguments: { name: 'boxH', value: 999 } },
        { id: 'bad-modify', tool: 'feature_modify', arguments: { ref: 'nonexistent_feature_99', patch: { height: 50 } } },
        { id: 'never-runs', tool: 'parameter_set', arguments: { name: 'never', value: 1 } },
      ],
    });
    assert.equal(failBatch.isError, true);
    assert.equal(failBatch.structuredContent.committed, false);
    assert.equal(failBatch.structuredContent.rolledBack, true);
    assert.equal(failBatch.structuredContent.failedStepIndex, 1);
    assert.equal(failBatch.structuredContent.failedTool, 'feature_modify');
    assert.equal(failBatch.structuredContent.revisionBefore, revAfterCommit);
    assert.equal(failBatch.structuredContent.revisionAfter, revAfterCommit);
    assert.equal((failBatch.structuredContent.refusal as { code: string }).code, 'BATCH_ROLLED_BACK');

    // Verify in-memory session revision & parameters AND on-disk bytes are 100% restored!
    assert.equal(mcp.getSessionState().revision, revAfterCommit);
    const snapAfterRollback = await callTool(mcp, 3, 'export_snapshot', {});
    assert.equal(snapAfterRollback.isError, false);
    assert.equal((snapAfterRollback.structuredContent.document as { revision: string }).revision, revAfterCommit);
    const diskBytesAfterFailure = readFileSync(docPath, 'utf8');
    assert.equal(diskBytesAfterFailure, diskBytesBeforeFailure, 'disk .bcad file must remain untouched after rolled-back batch');
  } finally {
    mcp.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
