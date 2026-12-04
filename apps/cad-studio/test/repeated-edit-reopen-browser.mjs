import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow, sha256 } from './flow-helper.mjs';

const output = process.argv[2];
const script = 'apps/cad-studio/test/repeated-edit-reopen-browser.mjs';
const f = await createFlow({
  name: 'repeated-edit-reopen',
  output,
  envFrozen: 'REPEATED_EDIT_REOPEN_FROZEN',
  initialFiles: [script],
  qualification: 'Repeated desktop History edits and keyboard discard preserve native Save bytes and reopen the correct same-ID model.',
  limits: ['32 edit/discard cycles in one session, not an elapsed-hours or leak certification. Measurements are page JS heap after GC and live page Worker count only. Native toolbar Save uses its download fallback; no multi-tab/project-folder or mobile coverage.'],
});

await f.run(async () => {
  const seed = JSON.parse(await readFile(new URL('./fixtures/bracket.bcad', import.meta.url), 'utf8'));
  const other = structuredClone(seed);
  other.nodes[0].max = [20, 8];
  // A stale reply for this file would still have the same feature and body IDs as the original.
  other.nodes[1].height = 9;
  const aFile = join(output, 'original-a.bcad');
  const bFile = join(output, 'same-id-b.bcad');
  await writeFile(aFile, JSON.stringify(seed));
  await writeFile(bFile, JSON.stringify(other));
  await f.newPage();
  const page = f.page;
  const cdp = await page.context().newCDPSession(page);
  const history = page.locator('.history .hs[data-node-index="1"]');
  const close = () => f.editor().getByRole('button', { name: 'Close editor', exact: true });
  const settled = async (doc, volume) => {
    await f.ready();
    await f.same(doc);
    await page.waitForFunction(expected => {
      const display = window.__studioBodies?.();
      return display?.bodies?.length === 1 && Math.abs(display.bodies[0].volume - expected) < 1e-7;
    }, volume);
  };
  const sample = async label => {
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize } = await cdp.send('Runtime.getHeapUsage');
    f.report.observations.push({ label, pageHeapBytes: usedSize, livePageWorkers: page.workers().length });
  };
  try {
    await f.openFile(aFile, 2);
    await settled(seed, 2160);
    await sample('after original Open');
    let accepted = seed;
    let beforeLast;
    for (let i = 1; i <= 32; i++) {
      f.phase = 'keyboard discard ' + i;
      await f.openFeatureEditor(1);
      const distance = f.editor().getByLabel('Distance', { exact: true });
      await distance.fill(String(60 + i));
      await close().focus();
      await page.keyboard.press('Enter');
      await f.editor().waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.activeElement?.matches('.history .hs[data-node-index="1"]'));
      await f.same(accepted);
      f.phase = 'committed edit ' + i;
      await history.focus();
      await page.keyboard.press('Enter');
      await f.editor().waitFor();
      await distance.fill(String(6 + i));
      beforeLast = accepted;
      accepted = structuredClone(beforeLast);
      accepted.nodes[1].height = 6 + i;
      await f.editor().getByRole('button', { name: 'Apply', exact: true }).click();
      await f.changed(beforeLast);
      await f.closeEditor();
      await settled(accepted, 360 * (6 + i));
      if (i === 16) await sample('after 16 edits');
    }
    await sample('after 32 edits');
    await f.undo();
    await settled(beforeLast, 360 * 37);
    await f.redo();
    await settled(accepted, 360 * 38);
    const saved = await f.save('retained-a');
    const hash = sha256(await readFile(saved.file));
    await f.snapshot('retained-a-before-switch');
    f.phase = 'same-ID project B Open';
    await f.openFile(bFile, 2);
    await settled(other, 1440);
    // By design Open is an Undo boundary, not a history reset.
    await f.undo();
    await settled(accepted, 13680);
    await f.redo();
    await settled(other, 1440);
    const savedOther = await f.save('retained-b');
    assert.notEqual(sha256(await readFile(savedOther.file)), hash);
    await sample('after same-ID B Open');
    await f.snapshot('same-id-b');
    f.phase = 'same-tab return to the original saved bytes';
    await f.openFile(saved.file, 2);
    await settled(accepted, 13680);
    await sample('after same-tab A reopen');
    assert.equal(sha256(await readFile(saved.file)), hash);
    await cdp.detach();
    await f.freshOpen(saved.file, accepted, 'retained-a-fresh-open');
    await f.page.waitForFunction(() => Math.abs(window.__studioBodies?.()?.bodies?.[0]?.volume - 13680) < 1e-7);
    f.report.observations.push({ committed: 32, discardedWithKeyboard: 32, captureSha256: hash, firstVolumeMM3: 2160, alternateVolumeMM3: 1440, reopenedVolumeMM3: 13680 });
  } finally {
    await cdp.detach().catch(() => {});
  }
});
