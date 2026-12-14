import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CORE_MCP_TOOL_NAMES,
  MAX_CONCURRENT_RENDER_JOBS,
  STRUCTURED_MCP_TOOLS,
  cancelRenderJob,
  createMcpDispatcher,
  getRenderJobStatus,
  measureToolExposureSavings,
  startRenderJob,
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

test('#3605 MCP exposes async render job tools + view_pick in full tier with honest readOnlyHint & core 10-tool budget preserved', () => {
  const metrics = measureToolExposureSavings(STRUCTURED_MCP_TOOLS);
  assert.equal(metrics.core.toolCount, 10);
  assert.ok(metrics.reductionPercent >= 50);

  const byName = new Map(STRUCTURED_MCP_TOOLS.map(t => [t.name, t]));
  const expectedTools = [
    ['render_job_start', false],
    ['render_job_status', true],
    ['render_job_cancel', false],
    ['render_job_export', false],
    ['view_pick', true],
  ] as const;

  for (const [name, expectedReadOnly] of expectedTools) {
    assert.equal(CORE_MCP_TOOL_NAMES.has(name), false, `${name} must not bloat core tool tier`);
    const spec = byName.get(name);
    assert.ok(spec, `expected ${name} in STRUCTURED_MCP_TOOLS`);
    assert.equal(spec.inputSchema.additionalProperties, false);
    assert.equal(spec.annotations.readOnlyHint, expectedReadOnly);
  }
});

test('#3605 full MCP visual verification loop: start -> status (cross-session) -> export PNG -> view_pick (TopoKey) -> inverse_edit -> cancel', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-visloop-'));
  const jobDir = mkdtempSync(join(tmpdir(), 'barocss-mcp-rjobs-'));
  const dispatcher = await createMcpDispatcher({
    workspaceDir: dir,
    renderJobDir: jobDir,
    toolExposure: 'full',
    paramCheck: 'strict',
  });

  try {
    // 1. Create a 60×40×20 box with a R4 corner fillet
    assert.equal((await callTool(dispatcher, 1, 'doc_create', { units: 'mm' })).isError, false);
    assert.equal(
      (await callTool(dispatcher, 2, 'feature_add', {
        features: [
          { kind: 'box', width: 60, depth: 40, height: 20 },
          { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.side1'], radius: 4 },
        ],
      })).isError,
      false,
    );

    // 2. Start async render job -> returns jobId + explicit CPU headless fallback metadata immediately
    const startRes = await callTool(dispatcher, 3, 'render_job_start', { labels: 'faces' });
    assert.equal(startRes.isError, false, JSON.stringify(startRes.structuredContent));
    const jobId = startRes.structuredContent.jobId as string;
    assert.match(jobId, /^rj_[a-f0-9]{16}$/);
    assert.equal(startRes.structuredContent.backend, 'cpu-headless-svg-raster');
    assert.equal(startRes.structuredContent.fallbackActive, true);

    // 3. Await status completion
    const statusRes = await callTool(dispatcher, 4, 'render_job_status', { jobId, waitMs: 10000 });
    assert.equal(statusRes.isError, false, JSON.stringify(statusRes.structuredContent));
    assert.equal(statusRes.structuredContent.status, 'completed');
    assert.equal(statusRes.structuredContent.progress, 100);
    assert.ok((statusRes.structuredContent.bytes as number) > 1000);

    // 4. Cross-session persistence check: a brand-new dispatcher queries the same jobId cleanly from disk!
    const freshDispatcher = await createMcpDispatcher({
      workspaceDir: dir,
      renderJobDir: jobDir,
      toolExposure: 'full',
      paramCheck: 'strict',
    });
    try {
      const persistedStatus = await callTool(freshDispatcher, 101, 'render_job_status', { jobId });
      assert.equal(persistedStatus.isError, false);
      assert.equal(persistedStatus.structuredContent.status, 'completed');
      assert.equal(persistedStatus.structuredContent.sha256, statusRes.structuredContent.sha256);

      // 5. Export PNG to scoped workspace path (deduping huge inline base64 by default)
      const pngOut = join(dir, 'part-v1.png');
      const expRes = await callTool(freshDispatcher, 102, 'render_job_export', { jobId, out: pngOut });
      assert.equal(expRes.isError, false, JSON.stringify(expRes.structuredContent));
      assert.equal(existsSync(pngOut), true);
      const writtenBytes = readFileSync(pngOut);
      // Verify PNG magic signature
      assert.deepEqual([...writtenBytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      assert.equal(expRes.structuredContent.image, undefined);
      assert.equal(expRes.structuredContent.out, realpathSync(pngOut));
      assert.equal(expRes.structuredContent.bytes, writtenBytes.byteLength);
      assert.equal(
        expRes.structuredContent.sha256,
        createHash('sha256').update(writtenBytes).digest('hex'),
      );

      // Export with includeInline: true returns base64 too
      const expInline = await callTool(freshDispatcher, 103, 'render_job_export', {
        jobId,
        out: join(dir, 'part-v1-inline.png'),
        includeInline: true,
      });
      assert.equal(expInline.isError, false);
      assert.equal(typeof expInline.structuredContent.image, 'string');
    } finally {
      freshDispatcher.dispose();
    }

    // 6. view_pick ray picks exact Box top face and returns TopoKey v2
    const pickTop = await callTool(dispatcher, 5, 'view_pick', { view: 'top', u: 0.5, v: 0.5 });
    assert.equal(pickTop.isError, false, JSON.stringify(pickTop.structuredContent));
    assert.equal(pickTop.structuredContent.hit, true);
    assert.equal(pickTop.structuredContent.faceName, 'n1.top');
    assert.match(pickTop.structuredContent.topoKey as string, /^topokey:v2:/);
    assert.deepEqual(pickTop.structuredContent.normal, [0, 0, 1]);

    // 7. view_pick ray picks exact Fillet curved face (corner x=60, y=0, r=4 -> center at (56, 4))
    const pickFillet = await callTool(dispatcher, 6, 'view_pick', {
      origin: [76, -16, 10],
      direction: [-1, 1, 0],
    });
    assert.equal(pickFillet.isError, false, JSON.stringify(pickFillet.structuredContent));
    assert.equal(pickFillet.structuredContent.hit, true);
    assert.equal(pickFillet.structuredContent.surfaceType, 'cylinder');
    assert.match(pickFillet.structuredContent.topoKey as string, /^topokey:v2:/);

    // 8. Feed picked face directly into inverse_edit (+5 mm height, +0 history nodes)
    const invEdit = await callTool(dispatcher, 7, 'inverse_edit', {
      face: pickTop.structuredContent.faceName as string,
      delta: 5,
    });
    assert.equal(invEdit.isError, false, JSON.stringify(invEdit.structuredContent));
    assert.equal(invEdit.structuredContent.class, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(invEdit.structuredContent.afterValue, 25);

    // 9. Cancel immediately after start transitions cleanly to cancelled
    const cancelStart = await callTool(dispatcher, 8, 'render_job_start', { labels: 'none' });
    assert.equal(cancelStart.isError, false);
    const cancelJobId = cancelStart.structuredContent.jobId as string;
    const cancelRes = await callTool(dispatcher, 9, 'render_job_cancel', { jobId: cancelJobId });
    assert.equal(cancelRes.isError, false);
    assert.equal(cancelRes.structuredContent.status, 'cancelled');
  } finally {
    dispatcher.dispose();
    rmSync(dir, { recursive: true, force: true });
    rmSync(jobDir, { recursive: true, force: true });
  }
});

test('renderJobs enforces MAX_CONCURRENT_RENDER_JOBS = 4 concurrency cap and releases slots on cancel/completion', async () => {
  assert.equal(MAX_CONCURRENT_RENDER_JOBS, 4);
  const jobDir = mkdtempSync(join(tmpdir(), 'barocss-render-cap-'));
  const doc = {
    schema: 'barocss-studio',
    schemaVersion: 1,
    units: 'mm',
    features: [],
  } as unknown as Parameters<typeof startRenderJob>[0];
  const startedIds: string[] = [];
  try {
    for (let i = 0; i < MAX_CONCURRENT_RENDER_JOBS; i++) {
      const rec = startRenderJob(doc, { jobDir, labels: 'none' });
      startedIds.push(rec.jobId);
    }
    assert.throws(
      () => startRenderJob(doc, { jobDir, labels: 'none' }),
      (err: unknown) =>
        err instanceof RangeError &&
        (err as Error & { code?: string }).code === 'RENDER_JOB_LIMIT_EXCEEDED',
    );
    for (const id of startedIds) {
      await cancelRenderJob(id, { jobDir });
      await getRenderJobStatus(id, { jobDir, waitMs: 500 });
    }
    const nextRec = startRenderJob(doc, { jobDir, labels: 'none' });
    await cancelRenderJob(nextRec.jobId, { jobDir });
    await getRenderJobStatus(nextRec.jobId, { jobDir, waitMs: 500 });
  } finally {
    rmSync(jobDir, { recursive: true, force: true });
  }
});
