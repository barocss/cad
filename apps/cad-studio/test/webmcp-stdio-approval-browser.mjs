import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createFlow } from './flow-helper.mjs';
import { currentPartRevision, withMcpSession } from './mcp-browser-session.mjs';

const output = resolve(process.argv[2]);
await mkdir(output);
const app = resolve(import.meta.dirname, '..');
const inputs = ['apps/cad-studio/test/webmcp-stdio-approval-browser.mjs',
  'apps/cad-studio/src/chat/useBrowserPartProposal.ts', 'apps/cad-studio/server/cadDoc.ts'];
const f = await createFlow({
  name: 'webmcp-stdio-approval', output, envFrozen: 'WEBMCP_POLICY_FROZEN',
  qualification: 'Compare explicit Studio approval and file-bound stdio L2 for the first Box, the first Cylinder, and one rectangular Extrude height edit.',
  limits: ['Blank origin primitives and one rectangular Extrude only; no new approval or direct-edit permissions.'],
  initialFiles: inputs, requiredFrozen: inputs, studioOriginOnly: true,
  chromeArgs: ['--enable-blink-features=WebMCP,WebMCPTesting'],
});
const file = join(output, 'stdio.bcad');
const readDoc = async () => JSON.parse(await readFile(file, 'utf8'));
const native = doc => ({ nodes: doc.nodes, outputs: doc.outputs, parameters: doc.parameters });
const rectangle = {
  area: 80 * 50,
  bounds: height => ({ min: [0, 0, 0], max: [80, 50, height] }),
};
const radius = 5;
const cylinder = {
  area: Math.PI * radius ** 2,
  bounds: height => ({ min: [-radius, -radius, 0], max: [radius, radius, height] }),
};
function assertVolume(actual, height, profile = rectangle) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - profile.area * height) < 1e-7,
    'native volume at ' + height + ' mm: ' + actual);
}

async function stdioEdit(kind, args, height, profile = rectangle) {
  await withMcpSession({ app, output, autonomy: 2, clientName: 'approval-comparison' }, file, kind, async call => {
    const expectedRevision = await currentPartRevision(call);
    await call('features', { ...args, expectedRevision });
    const result = await call('query', { action: 'mass' });
    assert.equal(result.bodies.length, 1);
    // Stdio mass is a rounded presentation result; the accepted native body is checked below in Studio.
    assert.equal(result.bodies[0].volume, Number((profile.area * height).toFixed(3)));
    assert.deepEqual(result.bodies[0].bbox, profile.bounds(height));
  });
  const doc = await readDoc();
  assert.equal(doc.proposals?.length ?? 0, 0);
  return native(doc);
}

const button = (name, parent = f.page) => parent.getByRole('button', { name, exact: true });
async function toolbar(name) {
  if (await button(name).isVisible()) return button(name).click();
  await button('More tools').click();
  await f.page.getByRole('menuitem', { name, exact: true }).click();
}
const chat = () => f.page.getByRole('complementary', { name: 'Chat', exact: true });
const versions = () => f.page.getByRole('complementary', { name: 'Versions panel', exact: true });
async function project() {
  if (!await versions().isVisible()) await toolbar('Project and versions');
  await versions().getByLabel('Browser project name').fill('Approval comparison');
  await button('Project in this browser', versions()).click();
  await versions().getByLabel('Project', { exact: true }).waitFor();
}
async function toolPresent(name, present) {
  await f.page.waitForFunction(async ([name, present]) =>
    (await document.modelContext.getTools()).some(tool => tool.name === name) === present, [name, present]);
}
async function invoke(name, args) {
  await toolPresent(name, true);
  return f.page.evaluate(async ({ name, args }) => {
    const tool = (await document.modelContext.getTools()).find(tool => tool.name === name);
    return JSON.parse(await document.modelContext.executeTool(tool, args));
  }, { name, args });
}
async function browserEdit(kind, tool, args, beforeHeight, height, stdio, profile = rectangle) {
  if (!await chat().isVisible()) await toolbar('AI Copilot');
  assert.equal(await chat().getByLabel('Autonomy', { exact: true }).inputValue(), '2');
  const dialog = f.page.getByRole('dialog', { name: 'Chat integrations' });
  if (!await dialog.isVisible()) await button('Integrations', chat()).click();
  await button('Share part summary and plane measurements with browser tools', dialog).click();
  const summary = await invoke('cad_part_summary', {});
  const starting = await f.doc();
  assertVolume(summary.bodies[0]?.volume ?? 0, beforeHeight, profile);
  if (beforeHeight) assert.deepEqual(summary.bodies[0].bounds, profile.bounds(beforeHeight));
  else assert.deepEqual(summary.bodies, []);
  await toolPresent(tool, false);
  await button('Allow one browser ' + kind + ' proposal', dialog).click();
  const reply = await invoke(tool, { ...args(summary), expectedRevision: summary.revision });
  assert.deepEqual(reply, { proposal: reply.proposal, applied: false, revision: summary.revision });
  await toolPresent(tool, false);
  if (await dialog.isVisible()) await button('Close integrations', dialog).click();
  const card = f.page.getByRole('listitem', { name: 'Proposal ' + reply.proposal, exact: true });
  await card.waitFor();
  const waiting = await f.doc();
  assert.deepEqual(native(waiting), native(starting));
  await button('Preview', card).click();
  await card.getByLabel('Volume change', { exact: true }).waitFor();
  assertVolume((await f.bodies()).bodies[0]?.volume ?? 0, beforeHeight, profile);
  await f.snapshot(kind + '-preview');
  await button('Accept', card).click();
  await f.changed(waiting);
  const accepted = await f.doc();
  assert.deepEqual(native(accepted), stdio);
  assert.equal(accepted.proposals.at(-1).decided.by, 'user');
  assertVolume((await f.bodies()).bodies[0].volume, height, profile);
  await f.page.getByRole('group', { name: 'History', exact: true }).locator('[data-node-index="1"]').waitFor();
  await toolbar('Undo');
  await f.same(waiting);
  assertVolume((await f.bodies()).bodies[0]?.volume ?? 0, beforeHeight, profile);
  await toolbar('Redo');
  await f.same(accepted);
  f.report.observations.push({ kind, reply, height, volume: profile.area * height, decision: 'user' });
  return accepted;
}

await f.run(async () => {
  await f.newPage();
  await toolbar('New part');
  await f.page.waitForFunction(() => window.__studioDoc?.nodes.length === 0);
  await f.ready();
  const blank = JSON.stringify(await f.doc());
  await writeFile(file, blank, { flag: 'wx' });
  const box = await stdioEdit('first-box', { action: 'command', command: 'box', values: { w: 80, d: 50, h: 10, x: 0, y: 0, z: 0 } }, 10);
  const cylinderHeight = 12;
  await writeFile(file, blank);
  const firstCylinder = await stdioEdit('first-cylinder', {
    action: 'command', command: 'cylinder', values: { r: radius, h: cylinderHeight, x: 0, y: 0, z: 0 },
  }, cylinderHeight, cylinder);
  // A separate native sketch and Extrude fixture starts both transports on the same saved feature history.
  const stock = {
    format: 'barocss-cad-model', schema: 3, units: 'mm', nextId: 2, parameters: {},
    nodes: [{ kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 10 }],
    outputs: { b1: { node: 1, side: 'solid' } },
  };
  await writeFile(file, JSON.stringify(stock));
  const edited = await stdioEdit('height', { action: 'edit', index: 1, values: { h: 15 } }, 15);

  await browserEdit('Box', 'cad_part_propose_box', () => ({ width: 80, depth: 50, height: 10 }), 0, 10, box);
  await f.openFile({ name: 'sketched-plate.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(stock)) }, 2);
  await f.same(stock);
  const accepted = await browserEdit('Extrude', 'cad_part_propose_extrude', summary => ({ body: summary.bodies[0].key, height: 15 }), 10, 15, edited);
  await project();
  await toolbar('Save');
  const filename = 'sketched-plate.bcad';
  await versions().getByRole('list', { name: 'Project documents' }).getByText(filename, { exact: true }).waitFor();
  await button('Close project', versions()).click();
  await versions().getByLabel('Project', { exact: true }).waitFor({ state: 'hidden' });
  await f.page.reload();
  await f.ready();
  await project();
  await button('Open ' + filename, versions()).click();
  await f.same(accepted);
  assertVolume((await f.bodies()).bodies[0].volume, 15);
  await f.page.getByRole('group', { name: 'History', exact: true }).locator('[data-node-index="1"]').waitFor();
  await f.page.keyboard.press('Escape');
  await f.page.keyboard.press('f');
  await f.snapshot('reopened');

  await f.newPage();
  await toolbar('New part');
  await f.page.waitForFunction(() => window.__studioDoc?.nodes.length === 0);
  await f.ready();
  const acceptedCylinder = await browserEdit('Cylinder', 'cad_part_propose_cylinder',
    () => ({ radius, height: cylinderHeight }), 0, cylinderHeight, firstCylinder, cylinder);
  const savedCylinder = await f.save('first-cylinder');
  assert.deepEqual(savedCylinder.doc, acceptedCylinder);
  await f.freshOpen(savedCylinder.file, acceptedCylinder, 'first-cylinder-reopened');
  assert.deepEqual(native(await f.doc()), firstCylinder);
  assertVolume((await f.bodies()).bodies[0].volume, cylinderHeight, cylinder);
  await f.page.getByRole('group', { name: 'History', exact: true }).locator('[data-node-index="1"]').waitFor();
  f.report.observations.push({ chrome: f.browser.version(), node: process.version });
});
