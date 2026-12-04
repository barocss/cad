import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readSavedStudioFile, sha256 } from './flow-helper.mjs';

export async function clickToolbar(page, name) {
  const tool = page.getByRole('button', { name, exact: true });
  if (!await tool.isVisible()) await page.getByRole('button', { name: 'More tools', exact: true }).click();
  await tool.click();
}

export async function saveTurn(f, label) {
  f.phase = 'Save ' + label;
  const expected = await f.doc();
  await f.page.evaluate(() => {
    delete window.__turnSaved;
    window.showSaveFilePicker = async () => ({
      createWritable: async () => {
        let bytes;
        return {
          write: async value => { bytes = new Uint8Array(await new Blob([value]).arrayBuffer()); },
          close: async () => { window.__turnSaved = Array.from(bytes); },
        };
      },
    });
  });
  await clickToolbar(f.page, 'Save');
  await f.page.waitForFunction(() => window.__turnSaved?.length > 0);
  const bytes = Buffer.from(await f.page.evaluate(() => window.__turnSaved));
  const { doc } = await readSavedStudioFile(bytes);
  assert.deepEqual(doc, expected);
  const file = join(f.output, label + '.bcad');
  await writeFile(file, bytes);
  f.report.files.push({ file, hash: sha256(bytes), semanticEquality: true });
  return { doc, file };
}
