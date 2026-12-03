// Run from the repository root with the standard desktop flow environment.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const count = Number(process.argv[3] ?? 9182);
assert.ok([2048, 9182].includes(count));
const parts = count === 2048 ? 1 : 518;
// The kernel evaluates each rigid rack as one native feature tree (512 features maximum).
const racks = Number(process.argv[4] ?? Math.ceil(count / 64));
const persistenceOnly = process.argv[5] === 'persistence-only';
const f = await createFlow({
  name: 'shared-assembly-file', envFrozen: 'ASSEMBLY_FILE_FROZEN', output: process.argv[2],
  qualification: 'Edit a repeated occurrence and move a rigid rack. Save and reopen the full assembly in a fresh desktop context.',
  initialFiles: ['apps/cad-studio/test/shared-assembly-file-browser.mjs'],
  studioOriginOnly: true,
  inspectorSource: `
    export { sharedAssembly } from '../../packages/barocss-cad-model/test/fixtures/shared-assembly';
    export { encodeStudioFile, readStudioFileWithCache, decodeStudioFile } from '@barocss/cad-model/engine/container';
  `,
});
await f.run(async () => {
  const { sharedAssembly, encodeStudioFile, readStudioFileWithCache, decodeStudioFile } = await import(f.inspector);
  const expected = sharedAssembly(count, parts, racks);
  const source = join(f.output, 'source.bcad');
  await writeFile(source, encodeStudioFile(expected));
  async function open(file) {
    await f.newPage();
    await f.page.setInputFiles('input[aria-label="Model file"]', file);
    await f.page.waitForFunction(n => window.__studioDoc?.instances?.length === n, racks + 1, { timeout: 180000 });
    await f.ready();
    if (persistenceOnly) return;
    await f.page.waitForFunction(n => {
      const bounds = window.__studioInstanceBounds?.() ?? [];
      return bounds.length === n && bounds.every(b => b.min && b.max);
    }, racks + 1, { timeout: 240000 });
  }
  async function move(id, x) {
    await f.page.locator(`[data-browser-instance-path="${id}"]`).click();
    const field = f.page.getByRole('complementary', { name: 'Instance', exact: true }).getByLabel('Instance X', { exact: true }).first();
    await field.fill(String(x));
    await field.press('Enter');
    await f.page.waitForFunction(([id, x]) => window.__studioDoc?.instances.find(i => i.id === id)?.position[0] === x, [id, x]);
    expected.instances.find(i => i.id === id).position[0] = x;
  }
  f.phase = 'Open assembly';
  await open(source);
  f.phase = 'Edit one repeated occurrence and move its neighboring rack';
  await move('block-0', -42);
  await move('rack-0', 24);
  // Transfer exactly the bytes passed to the file picker, after its writable has closed.
  f.phase = 'Save native assembly';
  await f.page.evaluate(() => {
    window.showSaveFilePicker = async () => ({
      createWritable: async () => {
        let encoded;
        return {
          write: async bytes => { encoded = await new Blob([bytes]).arrayBuffer(); },
          close: async () => { window.__savedAssembly = new Uint8Array(encoded).toBase64(); },
        };
      },
    });
  });
  await f.page.getByRole('button', { name: 'Save', exact: true }).click();
  await f.page.waitForFunction(() => !!window.__savedAssembly, null, { timeout: 180000 });
  const file = join(f.output, 'saved.bcad');
  await writeFile(file, Buffer.from(await f.page.evaluate(() => window.__savedAssembly), 'base64'));
  const saved = await readFile(file);
  const reopened = await readStudioFileWithCache(saved);
  assert.ok('doc' in reopened);
  assert.deepEqual(reopened.doc, expected);
  const table = JSON.parse((await decodeStudioFile(saved)).text).documents;
  assert.equal(table.length, parts + racks + 1);
  f.phase = 'Fresh Open';
  await open(file);
  // Transport JSON in one string to avoid per-property remote handles for large models.
  assert.deepEqual(JSON.parse(await f.page.evaluate(() => JSON.stringify(window.__studioDoc))), expected);
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  if (persistenceOnly) {
    await f.page.screenshot({ path: join(f.output, 'fresh-open.png') });
    f.report.observations.push({ count, parts, racks, storedDocuments: table.length, savedBytes: saved.length, occurrenceX: -42, rackX: 24, fullModelEqual: true, displayedBodies: 'not checked' });
    return;
  }
  await f.page.locator('[data-browser-instance-path="rack-0"]').click();
  const panel = f.page.getByRole('complementary', { name: 'Instance', exact: true });
  const bodyCount = panel.locator('.kv').filter({ hasText: /^Bodies / }).locator('b');
  assert.equal(Number(await bodyCount.innerText()), expected.instances[1].doc.instances.length);
  const status = await f.page.locator('.corner-left > .mono').innerText();
  const displayed = Number(status.replaceAll(',', '').match(/(\d+) solids?\b/)?.[1]);
  assert.equal(displayed, count, status);
  const bounds = await f.page.evaluate(() => window.__studioInstanceBounds());
  assert.equal(bounds.length, racks + 1);
  assert.ok(bounds.every(b => b.min && b.max));
  await f.page.screenshot({ path: join(f.output, 'fresh-open.png') });
  f.report.observations.push({ count, parts, racks, storedDocuments: table.length, savedBytes: saved.length, occurrenceX: -42, rackX: 24, visibleBounds: bounds.length, displayedBodies: displayed });
});
