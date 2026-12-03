import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const body = node => ({ node, side: 'solid' });
const stock = {
  format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nextId: 3,
  nodes: [
    { id: 'n0', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [20, 24], [10, 36], [10, 44], [0, 44]] },
    { id: 'n1', kind: 'revolve', sketch: 0, origin: [0, 0], axis: 'y', angle: 360 },
    { id: 'n2', kind: 'rotate', parent: body(1), axis: 'x', angle: 90, pivot: [0, 0, 0] },
  ],
  outputs: { b2: body(2) },
};

const f = await createFlow({
  name: 'shell-reducer', envFrozen: 'SHELL_REDUCER_FROZEN', output: process.argv[2],
  qualification: 'Open the neck of a reducer, edit its inclined wall, save and reopen in desktop Studio.',
  initialFiles: ['apps/cad-studio/test/shell-reducer-browser.mjs'],
  extraFrozen: ['packages/barocss-cad/src/blend/per-face-shell.ts'],
  studioOriginOnly: true,
});

async function volume(label, expected) {
  await f.ready();
  const { bodies } = await f.bodies();
  assert.equal(bodies.length, 1);
  assert.ok(Math.abs(bodies[0].volume - expected) < 1e-6, `${label}: ${bodies[0].volume} vs ${expected}`);
  f.report.observations.push({ label, volume: bodies[0].volume });
}

function verifyNode(doc, shoulder) {
  assert.deepEqual(doc.nodes.slice(0, 3), stock.nodes);
  const node = doc.nodes[3];
  assert.equal(node.kind, 'shell-walls');
  assert.deepEqual(node.parent, body(2));
  assert.deepEqual(node.open, ['n1.side4']);
  assert.deepEqual(node.walls, { 'n1.side0': 3, 'n1.side1': 2, 'n1.side2': shoulder, 'n1.side3': 1.5 });
  assert.deepEqual(Object.keys(node.sigs).sort(), [0, 1, 2, 3, 4].map(i => `n1.side${i}`));
}

await f.run(async () => {
  await f.newPage();
  const input = join(f.output, 'reducer-stock.bcad');
  await writeFile(input, JSON.stringify(stock));
  await f.openFile(input, 3);
  await volume('stock', 13200 * Math.PI);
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
  await f.worldClick([2, 1, 44]);
  await f.page.waitForFunction(() => window.__studioSelection?.selection?.faces.length === 1);
  await button('Iso').click();
  await frame();
  await f.page.evaluate(() => document.activeElement?.blur());
  await f.command('Shell');
  const hud = f.page.getByRole('dialog', { name: 'Shell', exact: true });
  await hud.getByLabel('Wall thickness', { exact: true }).selectOption('per-face');
  for (const [i, value] of [3, 2, 2.5, 1.5].entries()) {
    const field = hud.getByLabel(`side${i} wall`, { exact: true });
    await field.fill(String(value));
    await field.blur();
  }
  await hud.locator('.status').getByText('preview', { exact: true }).waitFor();
  await hud.getByRole('button', { name: 'Apply', exact: true }).click();
  await f.changed(stock);
  const applied = await f.doc();
  verifyNode(applied, 2.5);
  // Independent cylinder and frustum volumes are derived in shell-reducer.test.mjs.
  await volume('applied', 12775.020049508676);
  await f.openFeatureEditor(3);
  const neck = f.editor().getByLabel('side3 wall', { exact: true });
  await neck.fill('10');
  await f.editor().getByRole('button', { name: 'Apply', exact: true }).click();
  await f.editor().locator('.hud-error').waitFor();
  assert.deepEqual(await f.doc(), applied);
  await volume('refused edit', 12775.020049508676);
  await neck.fill('1.5');
  await f.editor().getByLabel('side2 wall', { exact: true }).fill('3.5');
  await f.applyEditor(applied, '01-edited');
  const edited = await f.doc();
  verifyNode(edited, 3.5);
  await volume('edited', 14010.439017786783);
  await f.undo();
  await f.same(applied);
  await volume('undo', 12775.020049508676);
  await f.redo();
  await f.same(edited);
  await volume('redo', 14010.439017786783);
  const saved = await f.save('reducer-edited');
  await f.freshOpen(saved.file, edited, '02-reopened');
  verifyNode(await f.doc(), 3.5);
  await volume('fresh open', 14010.439017786783);
  await button('Iso').click();
  await frame();
  await f.page.evaluate(() => window.__studioSetSection({ mode: 'plane', planes: [{ normal: [0, 1, 0], offset: 0 }] }));
  await f.page.waitForFunction(() => window.__studioSection?.()?.mode === 'plane');
  await f.openFeatureEditor(3);
  assert.equal(await f.editor().getByLabel('side2 wall', { exact: true }).inputValue(), '3.5');
  await f.snapshot('03-reopened-section');
});
