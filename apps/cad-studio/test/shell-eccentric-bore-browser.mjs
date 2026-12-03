import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const body = node => ({ node, side: 'solid' });
const stock = {
  format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nextId: 2,
  nodes: [
    { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20,
      holes: [[{ kind: 'arc', start: [13, 0], center: [8, 0], direction: 'cw' }]] },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
  ],
  outputs: { b1: body(1) },
};

const expectedVolume = wall => Math.PI * (7500 - 17 * ((20 - wall) ** 2 - 49));

const f = await createFlow({
  name: 'shell-eccentric-bore', envFrozen: 'SHELL_ECCENTRIC_BORE_FROZEN', output: process.argv[2],
  qualification: 'Edit an eccentric bushing, reject intersecting walls, and reopen the accepted native file.',
  initialFiles: ['apps/cad-studio/test/shell-eccentric-bore-browser.mjs'],
  extraFrozen: ['packages/barocss-cad/src/blend/per-face-shell.ts'],
  headless: false, studioOriginOnly: true,
});

async function volume(label, expected) {
  await f.ready();
  const { bodies } = await f.bodies();
  assert.equal(bodies.length, 1);
  assert.ok(Math.abs(bodies[0].volume - expected) < 1e-6, `${label}: ${bodies[0].volume} vs ${expected}`);
  f.report.observations.push({ label, volume: bodies[0].volume });
}

function verifyNode(doc, outerWall) {
  assert.deepEqual(doc.nodes.slice(0, 2), stock.nodes);
  const node = doc.nodes[2];
  assert.equal(node.kind, 'shell-walls');
  assert.deepEqual(node.parent, body(1));
  assert.deepEqual(node.open, ['n1.top']);
  assert.deepEqual(node.walls, { 'n1.bottom': 3, 'n1.side0': outerWall, 'n1.hole0.side0': 2 });
  assert.deepEqual(Object.keys(node.sigs).sort(), ['n1.bottom', 'n1.hole0.side0', 'n1.side0', 'n1.top']);
}

await f.run(async () => {
  await f.newPage();
  const input = join(f.output, 'eccentric-stock.bcad');
  await writeFile(input, JSON.stringify(stock));
  await f.openFile(input, 2);
  await volume('stock', 7500 * Math.PI);
  const frame = () => f.page.getByTitle('Frame all (F)', { exact: true }).click();
  const button = name => f.page.getByRole('button', { name, exact: true }).first();
  await button('Iso').click();
  await frame();
  await f.snapshot('00-stock');

  const filter = button('Selection filter');
  for (let i = 0; i < 6 && !(await filter.innerText()).includes('Faces'); i++) await filter.click();
  assert.match(await filter.innerText(), /Faces/);
  await button('Top').click();
  await frame();
  await f.worldClick([-8, 2, 20]);
  await f.page.waitForFunction(() => window.__studioSelection?.selection?.faces.length === 1);
  await button('Iso').click();
  await frame();
  await f.page.evaluate(() => document.activeElement?.blur());
  await f.command('Shell');
  const hud = f.page.getByRole('dialog', { name: 'Shell', exact: true });
  await hud.getByLabel('Wall thickness', { exact: true }).selectOption('per-face');
  for (const [label, value] of [['bottom', 3], ['side0', 2], ['hole0.side0', 2]]) {
    const field = hud.getByLabel(`${label} wall`, { exact: true });
    await field.fill(String(value));
    await field.blur();
  }
  await hud.locator('.status').getByText('preview', { exact: true }).waitFor();
  await hud.getByRole('button', { name: 'Apply', exact: true }).click();
  await f.changed(stock);
  const applied = await f.doc();
  verifyNode(applied, 2);
  await volume('applied', expectedVolume(2));
  await f.openFeatureEditor(2);
  const outer = f.editor().getByLabel('side0 wall', { exact: true });
  await outer.fill('6');
  await f.editor().getByRole('button', { name: 'Apply', exact: true }).click();
  const error = f.editor().locator('.hud-error');
  await error.waitFor();
  await error.getByText('Kernel detail', { exact: true }).click();
  assert.match(await error.innerText(), /n1\.hole0\.side0/);
  assert.match(await error.innerText(), /n1\.side0/);
  await f.same(applied);
  await volume('refused edit', expectedVolume(2));
  await f.snapshot('01-refused');
  await outer.fill('3');
  await f.applyEditor(applied, '02-edited');
  const edited = await f.doc();
  verifyNode(edited, 3);
  await volume('edited', expectedVolume(3));
  await f.undo();
  await f.same(applied);
  await volume('undo', expectedVolume(2));
  await f.redo();
  await f.same(edited);
  await volume('redo', expectedVolume(3));
  const saved = await f.save('eccentric-edited');
  await f.freshOpen(saved.file, edited, '03-reopened');
  verifyNode(await f.doc(), 3);
  await volume('fresh open', expectedVolume(3));
  await button('Iso').click();
  await frame();
  await f.page.evaluate(() => window.__studioSetSection({ mode: 'plane', planes: [{ normal: [0, 1, 0], offset: 0 }] }));
  await f.page.waitForFunction(() => window.__studioSection?.()?.mode === 'plane');
  await f.openFeatureEditor(2);
  assert.equal(await f.editor().getByLabel('side0 wall', { exact: true }).inputValue(), '3');
  await f.snapshot('04-reopened-section');
});
