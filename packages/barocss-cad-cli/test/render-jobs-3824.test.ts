import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rectanglePart } from '@barocss/cad-model/engine/doc';
import {
  HEADLESS_RENDER_CAPABILITY,
  cancelRenderJob,
  getRenderJobStatus,
  startRenderJob,
} from '../src/renderJobs.ts';

test('#3824 getRenderJobStatus clears and unrefs its waitMs timeout immediately when inflight job completes', async () => {
  const jobDir = mkdtempSync(join(tmpdir(), 'barocss-rjob-3824-timer-'));
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;

  const createdTimers: Array<{ delay: number; unrefCalled: boolean; cleared: boolean; handle: ReturnType<typeof setTimeout> }> = [];
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    const handle = origSetTimeout(fn, delay, ...args);
    const entry = { delay: Number(delay ?? 0), unrefCalled: false, cleared: false, handle };
    if (handle && typeof handle.unref === 'function') {
      const origUnref = handle.unref.bind(handle);
      handle.unref = () => {
        entry.unrefCalled = true;
        return origUnref();
      };
    }
    createdTimers.push(entry);
    return handle;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
    const found = createdTimers.find(t => t.handle === handle);
    if (found) found.cleared = true;
    return origClearTimeout(handle);
  }) as typeof clearTimeout;

  try {
    const doc = rectanglePart(40, 30, 20);
    const job = startRenderJob(doc, { jobDir, labels: 'faces' });
    const done = await getRenderJobStatus(job.jobId, { jobDir, waitMs: 30_000 });
    assert.ok(done);
    assert.equal(done.status, 'completed');

    const waitTimers = createdTimers.filter(t => t.delay === 30_000);
    assert.equal(waitTimers.length, 1, 'expected exactly one 30s waitMs timer');
    assert.equal(waitTimers[0].unrefCalled, true, 'waitMs timer must call .unref()');
    assert.equal(waitTimers[0].cleared, true, 'waitMs timer must be cleared in finally once inflight resolves');
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    rmSync(jobDir, { recursive: true, force: true });
  }
});

test('#3824 cancelRenderJob cancels queued in-process jobs and cleanly marks orphan cross-restart disk jobs cancelled without leaking active state', async () => {
  const jobDir = mkdtempSync(join(tmpdir(), 'barocss-rjob-3824-cancel-'));
  try {
    // 1. Queued in-process job: cancel synchronously before setImmediate worker runs
    const doc = rectanglePart(30, 20, 15);
    const queued = startRenderJob(doc, { jobDir, labels: 'none' });
    assert.equal(queued.status, 'queued');
    const cancelledQueued = cancelRenderJob(queued.jobId, { jobDir });
    assert.ok(cancelledQueued);
    assert.equal(cancelledQueued.status, 'cancelled');
    // Calling cancel a second time is idempotent
    const cancelledAgain = cancelRenderJob(queued.jobId, { jobDir });
    assert.equal(cancelledAgain?.status, 'cancelled');
    // Allow queued setImmediate callback to run and observe cancellation without overwriting with completed
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setTimeout(resolve, 25));
    const afterTick = await getRenderJobStatus(queued.jobId, { jobDir });
    assert.equal(afterTick?.status, 'cancelled');

    // 2. Orphan cross-restart jobs persisted on disk (not in activePromises)
    for (const [jobId, status] of [
      ['rj_0123456789abcdef', 'queued'],
      ['rj_fedcba9876543210', 'running'],
    ] as const) {
      const orphan = {
        schema: 'barocss-cad-render-job',
        schemaVersion: 1,
        jobId,
        status,
        progress: status === 'running' ? 25 : 0,
        backend: HEADLESS_RENDER_CAPABILITY.backend,
        fallbackActive: HEADLESS_RENDER_CAPABILITY.fallbackActive,
        rendererCapability: HEADLESS_RENDER_CAPABILITY,
        docRevision: 'rev-orphan',
        labels: 'faces',
        highlight: [],
        createdAt: new Date().toISOString(),
        startedAt: status === 'running' ? new Date().toISOString() : null,
        completedAt: null,
        elapsedMs: null,
        pngPath: null,
        bytes: null,
        sha256: null,
        views: null,
        legend: null,
        notes: [],
        error: null,
      };
      writeFileSync(join(jobDir, `${jobId}.json`), `${JSON.stringify(orphan, null, 2)}\n`, 'utf8');
      const res = cancelRenderJob(jobId, { jobDir });
      assert.ok(res);
      assert.equal(res.status, 'cancelled');
      assert.ok(res.completedAt !== null);
      const reloaded = await getRenderJobStatus(jobId, { jobDir });
      assert.equal(reloaded?.status, 'cancelled');
    }
  } finally {
    rmSync(jobDir, { recursive: true, force: true });
  }
});
