// Run with the same PW_DIR and CHROME as drawing-sheets-browser.mjs. Pass an empty artifact directory.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const fixture = 'test/fixtures/b06-counterbore-two-sheets-depth-four.bcad';
const f = await createFlow({
  name: 'drawing-export-profiles', qualification: '#819 editable two-sheet drawing export profiles',
  envFrozen: 'DRAWING_PROFILES_FROZEN', output: process.argv[2], studioOriginOnly: true,
  initialFiles: ['apps/cad-studio/test/drawing-export-profiles-browser.mjs', 'apps/cad-studio/' + fixture,
    ...['svg', 'pdf', 'dxf'].map(format => `packages/barocss-cad-model/src/io/${format}.ts`)],
});
const button = name => f.page.getByRole('button', { name, exact: true });
const sheet = n => f.page.getByRole('tablist', { name: 'Sheets', exact: true }).getByRole('tab').filter({ hasText: 'Sheet ' + n });

async function exportFile(action, file) {
  const [download] = await Promise.all([f.page.waitForEvent('download'), button(action).click()]);
  await download.saveAs(join(f.output, file));
  f.report.files.push({ file, studioFilename: download.suggestedFilename() });
}

async function exportDrawing(stage) {
  f.phase = stage + ' drawing exports';
  if (!(await f.page.locator('svg[aria-label="Drawing sheet"]').count())) await button('Draw').click();
  const inspector = f.page.getByRole('complementary', { name: 'Drawing settings' });
  await inspector.getByRole('tab', { name: 'Export', exact: true }).click();
  for (const number of [1, 2]) {
    await sheet(number).click();
    const prefix = stage + '-sheet-' + number;
    await exportFile('Export SVG', prefix + '.svg');
    for (const version of ['AC1015', 'AC1009']) {
      await f.page.getByLabel('DXF version', { exact: true }).selectOption(version);
      await exportFile('Export DXF', prefix + '-' + version + '.dxf');
      if (number === 1) await exportFile('Export section DXF', stage + '-section-' + version + '.dxf');
    }
  }
  for (const mode of ['text', 'outline']) {
    await f.page.getByLabel('PDF text mode', { exact: true }).selectOption(mode);
    await exportFile('Export PDF', stage + '-' + mode + '.pdf');
  }
  await sheet(1).click();
  await f.snapshot(stage + '-drawing');
}

await f.run(async () => {
  const seed = JSON.parse(await readFile(join(f.app, fixture), 'utf8'));
  seed.parameters.thickness = 12;
  seed.nodes[1].height = { expr: 'thickness' };
  Object.assign(seed.drawing, { title: 'Profile check', scale: 1, units: 'mm', dual: true,
    precision: { mm: 3, inch: 4 }, sections: [{ id: 'A', view: 'front', at: 0 }] });
  const input = join(f.output, 'seed.bcad');
  await writeFile(input, JSON.stringify(seed));
  await f.newPage();
  await f.openFile(input, seed.nodes.length);
  await exportDrawing('before');

  // A separate browser context edits the same native source through the Parameters panel.
  await f.newPage();
  await f.openFile(input, seed.nodes.length);
  await f.setParameter('thickness', 14.625, 'edit-thickness');
  const edited = await f.doc();
  assert.deepEqual(edited.nodes, seed.nodes);
  assert.equal(edited.parameters.thickness, 14.625);
  const saved = await f.save('edited-profiles');
  f.phase = 'fresh open edited document';
  await f.newPage();
  await f.openFile(saved.file, edited.nodes.length);
  assert.deepEqual(await f.doc(), edited);
  await f.snapshot('reopened');
  await exportDrawing('after');
  assert.deepEqual(await f.doc(), edited);
});
