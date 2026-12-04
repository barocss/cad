import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createFlow, sha256 } from './flow-helper.mjs';
import { installD525DeviceRecoveryObserver } from './native-device-recovery-observer.mjs';

const script = 'apps/cad-studio/test/gpu-process-loss-edit-browser.mjs';
const f = await createFlow({
  name: 'gpu-process-loss-edit',
  output: process.argv[2],
  envFrozen: 'GPU_PROCESS_LOSS_FROZEN',
  initialFiles: [script, 'apps/cad-studio/test/native-device-recovery-observer.mjs'],
  extraFrozen: ['packages/barocss-gpu/src/viewer/viewer.ts'],
  qualification: 'Recover an accepted unsaved History edit after one isolated Chrome GPU process loss.',
  limits: ['Desktop Mac Chrome, one GPU-process fault, synthetic extrusion only. Not systemic GPU or engine-worker loss.'],
  chromeArgs: ['--enable-gpu-benchmarking', '--disable-background-networking'],
  studioOriginOnly: true,
});

await f.run(async () => {
  const fixture = new URL('./fixtures/bracket.bcad', import.meta.url);
  const before = JSON.parse(await readFile(fixture, 'utf8'));
  const edited = structuredClone(before);
  edited.nodes[1].height = 38;
  await f.newPage();
  const page = f.page;
  const settle = async doc => {
    await f.same(doc);
    await f.page.waitForFunction(volume => {
      const bodies = window.__studioBodies?.()?.bodies;
      return bodies?.length === 1 && Math.abs(bodies[0].volume - volume) < 1e-7;
    }, 30 * 12 * doc.nodes[1].height);
  };
  f.phase = 'verify hardware-backed Chrome WebGPU and isolated test hook';
  const gpu = await page.evaluate(() => {
    const info = window.__studioViewer?.computeDevice?.adapterInfo;
    return { renderer: document.querySelector('.viewport')?.dataset.renderer,
      hook: typeof globalThis.chrome?.gpuBenchmarking?.crashGpuProcess,
      vendor: info?.vendor, architecture: info?.architecture, fallback: info?.isFallbackAdapter };
  });
  f.report.observations.push({ gpu });
  assert.equal(gpu.renderer, 'webgpu');
  assert.equal(gpu.fallback, false);
  assert.match(gpu.vendor, /apple|amd|intel|nvidia/i);
  assert.equal(gpu.hook, 'function');
  await f.openFile(decodeURIComponent(fixture.pathname), 2);
  await settle(before);
  const original = await f.save('original-before-loss');
  const originalHash = sha256(await readFile(original.file));
  await f.openFeatureEditor(1);
  await f.editor().getByLabel('Distance', { exact: true }).fill('38');
  await f.editor().getByRole('button', { name: 'Apply', exact: true }).click();
  await f.changed(before);
  await f.closeEditor();
  await settle(edited);

  const freshTopFace = async () => {
    await page.locator('.views').getByRole('button', { name: 'Top', exact: true }).click();
    await page.keyboard.press('f');
    const filter = page.getByRole('button', { name: 'Selection filter', exact: true });
    for (let i = 0; i < 6 && !/Faces/i.test(await filter.innerText()); i++) await filter.click();
    assert.match(await filter.innerText(), /Faces/i);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__studioSelection?.selection.faces.length === 0);
    await page.waitForTimeout(350);
    const point = await page.evaluate(() => window.__studioScreenOf([15, 6, 38]));
    assert.ok(point?.every(Number.isFinite));
    await page.mouse.click(...point);
    await page.waitForFunction(() => window.__studioSelection?.selection.faces.length === 1, null, { timeout: 8000 });
    return page.evaluate(() => window.__studioSelection.selection.faces[0]);
  };
  f.phase = 'baseline face pick and accepted dirty revision';
  const picked = await freshTopFace();
  const dirty = () => page.locator('[aria-label="Unsaved changes"]').count();
  assert.equal(await dirty(), 1);
  await page.evaluate(installD525DeviceRecoveryObserver);
  await f.snapshot('01-unsaved-before-loss');
  f.phase = 'one actual Chrome GPU process loss and replacement frame';
  await page.evaluate(() => globalThis.chrome.gpuBenchmarking.crashGpuProcess());
  await page.waitForFunction(() => {
    const s = window.__d525Device.snapshot();
    return s.ready && s.replacement && !s.recoveryPending &&
      s.events.some(e => e.kind === 'actual-onRecover-called');
  }, null, { timeout: 30000 });
  const recovered = await page.evaluate(async () => {
    const v = window.__studioViewer;
    await v.frame();
    await v.computeDevice.queue.onSubmittedWorkDone();
    return window.__d525Device.snapshot();
  });
  const lost = recovered.events.filter(e => e.kind === 'original-native-device-lost');
  assert.equal(lost.length, 1);
  assert.equal(lost[0].reason, 'unknown');
  assert.equal(recovered.events.filter(e => e.kind === 'viewer-lose-entered').length, 1);
  assert.equal(recovered.events.filter(e => e.kind === 'actual-onRecoverError-called').length, 0);
  await settle(edited);
  assert.equal(await dirty(), 1);
  f.report.observations.push({ lostReason: lost[0].reason, replacement: recovered.replacement, notices: recovered.notices });
  f.phase = 'fresh face pick and Undo/Redo after replacement frame';
  await f.dismissToasts();
  assert.deepEqual(await freshTopFace(), picked);
  await f.snapshot('02-recovered-fresh-face-pick');
  await f.undo();
  await settle(before);
  await f.redo();
  await settle(edited);
  const saved = await f.save('accepted-after-loss');
  assert.equal(sha256(await readFile(original.file)), originalHash);
  assert.notEqual(sha256(await readFile(saved.file)), originalHash);
  await f.freshOpen(saved.file, edited, '03-edited-fresh-open');
  await settle(edited);
  f.report.observations.push({ baselineVolumeMM3: 2160, recoveredVolumeMM3: 13680, originalFileUnchanged: true, freshFace: picked });
});
