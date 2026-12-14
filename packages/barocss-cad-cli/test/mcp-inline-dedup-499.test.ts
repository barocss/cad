import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMcpDispatcher } from '../src/index.ts';
import { validateToolArguments } from '../src/mcpHardening.ts';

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

test('MCP render_preview with `out` omits large inline base64 payload by default and allows opt-in `includeInline: true`', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-dedup-preview-'));
  const dispatcher = await createMcpDispatcher({ workspaceDir: dir, paramCheck: 'strict' });
  try {
    const newRes = await callTool(dispatcher, 1, 'doc_create', { units: 'mm' });
    assert.equal(newRes.isError, false);
    const addRes = await callTool(dispatcher, 10, 'feature_add', {
      features: [{ kind: 'box', width: 20, depth: 20, height: 10 }],
    });
    assert.equal(addRes.isError, false);

    // 1. With `out` and default includeInline=false: omits inline `image` base64
    const outFile = join(dir, 'preview-dedup.png');
    const dedupRes = await callTool(dispatcher, 2, 'render_preview', {
      out: outFile,
    });
    assert.equal(dedupRes.isError, false);
    assert.equal(existsSync(outFile), true);
    const writtenBytes = readFileSync(outFile);
    const expectedSha = createHash('sha256').update(writtenBytes).digest('hex');

    assert.equal(dedupRes.structuredContent.image, undefined);
    assert.equal(dedupRes.structuredContent.out, realpathSync(outFile));
    assert.equal(dedupRes.structuredContent.bytes, writtenBytes.byteLength);
    assert.equal(dedupRes.structuredContent.imageSha256, expectedSha);
    assert.ok(dedupRes.structuredContent.views && typeof dedupRes.structuredContent.views === 'object');

    // 2. With `out` AND `includeInline: true`: includes inline base64
    const outFileInline = join(dir, 'preview-inline.png');
    const inlineRes = await callTool(dispatcher, 3, 'render_preview', {
      out: outFileInline,
      includeInline: true,
    });
    assert.equal(inlineRes.isError, false);
    assert.equal(typeof inlineRes.structuredContent.image, 'string');
    assert.ok((inlineRes.structuredContent.image as string).length > 20);
    assert.equal(inlineRes.structuredContent.bytes, readFileSync(outFileInline).byteLength);

    // 3. Without `out`: always returns inline base64
    const noOutRes = await callTool(dispatcher, 4, 'render_preview', {});
    assert.equal(noOutRes.isError, false);
    assert.equal(typeof noOutRes.structuredContent.image, 'string');
    assert.equal(noOutRes.structuredContent.out, null);
  } finally {
    dispatcher.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP export_script with `out` omits inline source payload by default and allows opt-in `includeInline: true`', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-dedup-script-'));
  const dispatcher = await createMcpDispatcher({ workspaceDir: dir, paramCheck: 'strict' });
  try {
    const newRes = await callTool(dispatcher, 1, 'doc_create', { units: 'mm' });
    assert.equal(newRes.isError, false);
    const addRes = await callTool(dispatcher, 10, 'feature_add', {
      features: [{ kind: 'box', width: 20, depth: 20, height: 10 }],
    });
    assert.equal(addRes.isError, false);

    // 1. With `out` and default includeInline=false: omits `text` and `script`
    const outPath = join(dir, 'part-dedup.js');
    const dedupRes = await callTool(dispatcher, 2, 'export_script', {
      format: 'js',
      out: outPath,
    });
    assert.equal(dedupRes.isError, false);
    assert.equal(existsSync(outPath), true);
    const writtenBuf = readFileSync(outPath);
    const expectedSha = createHash('sha256').update(writtenBuf).digest('hex');

    assert.equal(dedupRes.structuredContent.text, undefined);
    assert.equal(dedupRes.structuredContent.script, undefined);
    assert.equal(dedupRes.structuredContent.out, realpathSync(outPath));
    assert.equal(dedupRes.structuredContent.bytes, writtenBuf.byteLength);
    assert.equal(dedupRes.structuredContent.sha256, expectedSha);
    assert.ok(dedupRes.structuredContent.metadata && typeof dedupRes.structuredContent.metadata === 'object');

    // 2. With `out` AND `includeInline: true`: includes `text` and `script`
    const outPathInline = join(dir, 'part-inline.js');
    const inlineRes = await callTool(dispatcher, 3, 'export_script', {
      format: 'js',
      out: outPathInline,
      includeInline: true,
    });
    assert.equal(inlineRes.isError, false);
    assert.equal(typeof inlineRes.structuredContent.text, 'string');
    assert.ok(inlineRes.structuredContent.script && typeof inlineRes.structuredContent.script === 'object');
    assert.equal(inlineRes.structuredContent.bytes, readFileSync(outPathInline).byteLength);

    // 3. Without `out`: includes `text` and `script`
    const noOutRes = await callTool(dispatcher, 4, 'export_script', { format: 'js' });
    assert.equal(noOutRes.isError, false);
    assert.equal(typeof noOutRes.structuredContent.text, 'string');
    assert.equal(noOutRes.structuredContent.out, null);
  } finally {
    dispatcher.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP strict runtime schema validation rejects unknown keys, missing required fields, and length/item bounds', async () => {
  // Direct unit check: additionalProperties: false even when `properties` is omitted
  const noPropsCheck = validateToolArguments(
    'zero_arg_tool',
    { type: 'object', additionalProperties: false },
    { sneaky: 1 },
    'strict',
  );
  assert.equal(noPropsCheck.ok, false);
  assert.equal(noPropsCheck.issues[0]?.kind, 'unknown-param');

  // Direct unit check: minLength / maxLength / minItems / maxItems
  const boundsCheck = validateToolArguments(
    'bounded_tool',
    {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 5 },
        tags: { type: 'array', minItems: 1, maxItems: 2 },
      },
    },
    { name: 'a', tags: [] },
    'strict',
  );
  assert.equal(boundsCheck.ok, false);
  assert.equal(boundsCheck.issues.length, 2);

  // End-to-end strict tools/call & batch rejection
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-schema-strict-'));
  const dispatcher = await createMcpDispatcher({ workspaceDir: dir, paramCheck: 'strict' });
  try {
    const unknownRes = await callTool(dispatcher, 1, 'render_preview', {
      unexpectedFlag: true,
    });
    assert.equal(unknownRes.isError, true);
    assert.equal((unknownRes.structuredContent.refusal as { code: string }).code, 'INVALID_PARAMS');

    const missingReqRes = await callTool(dispatcher, 2, 'doc_open', {});
    assert.equal(missingReqRes.isError, true);
    assert.equal((missingReqRes.structuredContent.refusal as { code: string }).code, 'INVALID_PARAMS');

    // Batch must also enforce strict schema validation & roll back
    const batchRes = await callTool(dispatcher, 3, 'batch', {
      steps: [
        { tool: 'doc_create', arguments: { units: 'mm' } },
        { tool: 'render_preview', arguments: { bogusParam: 123 } },
      ],
    });
    assert.equal(batchRes.isError, true);
    assert.equal((batchRes.structuredContent.refusal as { code: string }).code, 'BATCH_ROLLED_BACK');
  } finally {
    dispatcher.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
