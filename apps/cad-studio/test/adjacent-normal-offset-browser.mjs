import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow, readSavedStudioFile, sha256 } from './flow-helper.mjs';

const fileName = 'adjacent-offset.bcad';
const f = await createFlow({
  name: 'adjacent-normal-offset', envFrozen: 'OFFSET_SOURCE_FROZEN',
  output: process.argv[2], headless: false, studioOriginOnly: true,
  initialFiles: ['apps/cad-studio/test/adjacent-normal-offset-browser.mjs',
    'packages/barocss-cad/src/features/transform-face.ts',
    'packages/barocss-cad-model/src/app/transformFaceCommand.ts'],
  qualification: 'Desktop normal offset of the top and front planes of a rectangular extrusion.',
});
const seed = {
  format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nextId: 2,
  nodes: [
    { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [20, 12] },
    { kind: 'extrude', id: 'n1', sketch: 0, height: 8 },
  ], outputs: { b1: { node: 1, side: 'solid' } },
};
const button = (name, scope = f.page) => scope.getByRole('button', { name, exact: true });
const hud = () => f.page.getByRole('dialog', { name: 'Transform face', exact: true });
async function pickPair() {
  const filter = button('Selection filter');
  for (let i = 0; i < 6 && !(await filter.innerText()).includes('Faces'); i++) await filter.click();
  for (const [view, point, count] of [['Top', [10, 6, 8], 1], ['Front', [10, 0, 4], 2]]) {
    await button(view).click();
    await f.page.getByTitle('Frame all (F)', { exact: true }).click();
    if (count === 2) await f.page.keyboard.down('Shift');
    try { await f.worldClick(point); } finally { if (count === 2) await f.page.keyboard.up('Shift'); }
    await f.page.waitForFunction(n => window.__studioSelection.selection.faces.length === n, count);
  }
  await button('Iso').click();
}
async function start() {
  await f.page.evaluate(() => document.activeElement?.blur());
  await f.command('Transform face');
  await hud().getByLabel('Mode', { exact: true }).selectOption('normal-offset');
  await hud().locator('.status').getByText('preview', { exact: true }).waitFor();
}
async function volume(expected) {
  const { bodies } = await f.bodies();
  assert.equal(bodies.length, 1);
  assert.ok(Math.abs(bodies[0].volume - expected) < 1e-7, JSON.stringify(bodies[0]));
}
async function saveProject(doc) {
  const panel = f.page.getByRole('complementary', {name: 'Versions panel'});
  if (!(await panel.isVisible())) await button('Project and versions').click();
  const project = 'Normal offset qualification';
  await panel.getByLabel('Browser project name').fill(project);
  await button('Project in this browser', panel).click();
  await panel.getByLabel('Project', {exact: true}).waitFor();
  await button('Save').click();
  await panel.getByRole('list', {name: 'Project documents'}).getByText(fileName, {exact: true}).waitFor();
  await f.page.getByLabel('Unsaved changes', {exact: true}).waitFor({state: 'hidden'});
  const bytes = Buffer.from(await f.page.evaluate(async ([project, fileName]) => {
    const projects = await (await navigator.storage.getDirectory()).getDirectoryHandle('projects');
    const folder = await projects.getDirectoryHandle(project);
    const file = await (await folder.getFileHandle(fileName)).getFile();
    return [...new Uint8Array(await file.arrayBuffer())];
  }, [project, fileName]));
  assert.deepEqual((await readSavedStudioFile(bytes)).doc, doc);
  const path = join(f.output, fileName);
  await writeFile(path, bytes);
  f.report.files.push({fileName, sha256: sha256(bytes), bytes: bytes.length});
  return path;
}

await f.run(async () => {
  await f.newPage();
  await f.openFile({ name: fileName, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(seed)) }, 2);
  const original = await f.doc();
  await volume(1920);
  await pickPair();
  const selected = await f.page.evaluate(() => window.__studioSelection.selection);
  await start();
  await f.same(original);
  await f.snapshot('01-preview');
  await button('Cancel', hud()).click();
  await f.same(original);
  await volume(1920);
  assert.deepEqual(await f.page.evaluate(() => window.__studioSelection.selection), selected);
  await start();
  await hud().getByLabel('Normal distance').fill('-8');
  await hud().getByLabel('Normal distance').blur();
  await hud().locator('.status').getByText('refused', { exact: true }).waitFor();
  assert.equal(await button('Apply', hud()).isEnabled(), false);
  await f.same(original);
  await hud().getByLabel('Normal distance').fill('2');
  await hud().getByLabel('Normal distance').blur();
  await hud().locator('.status').getByText('preview', { exact: true }).waitFor();
  await button('Apply', hud()).click();
  await f.changed(original);
  const changed = await f.doc(), node = changed.nodes.at(-1);
  assert.deepEqual(node.faces, ['n1.top', 'n1.side0']);
  assert.deepEqual(node.parent, seed.outputs.b1);
  assert.equal(node.distance, 2);
  await volume(2800);
  await f.undo();
  await f.same(original);
  await volume(1920);
  await f.redo();
  await f.same(changed);
  await volume(2800);
  const file = await saveProject(changed);
  await f.freshOpen(file, changed, '02-reopened');
  await volume(2800);
  await f.openFeatureEditor(2);
  assert.equal(await f.editor().getByLabel('Normal distance').inputValue(), '2');
  await f.snapshot('03-reopened-distance');
});
