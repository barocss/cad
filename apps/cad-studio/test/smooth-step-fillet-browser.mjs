import assert from 'node:assert/strict';
import { createFlow } from './flow-helper.mjs';

const slope = Math.tan(Math.PI / 18);
const profile = depth => [[0, 0], [40, 0], [40 + depth * slope, depth], [depth * slope, depth]];
const solid = node => ({ node, side: 'solid' });
const foot = 'n1.top|n3.side2';
const stock = {
  format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nextId: 6,
  nodes: [
    { id: 'n0', kind: 'sketch', profile: 'polygon', points: profile(30) },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
    { id: 'n2', kind: 'sketch', profile: 'polygon', points: profile(15) },
    { id: 'n3', kind: 'extrude', sketch: 2, height: 10, from: 10 },
    { id: 'n4', kind: 'union', left: solid(1), right: solid(3) },
    { id: 'n5', kind: 'fillet', parent: solid(4), edges: ['n3.side2|n3.top'], radius: 4 },
  ],
  outputs: { b5: solid(5) },
};
const f = await createFlow({
  name: 'smooth-step-fillet', output: process.argv[2], envFrozen: 'SMOOTH_STEP_FROZEN',
  qualification: 'Vary the radius across the smooth boundary on a 10-degree oblique step.',
  studioOriginOnly: true,
  initialFiles: ['apps/cad-studio/test/smooth-step-fillet-browser.mjs', 'packages/barocss-cad/src/blend/rolling-ball.ts'],
});
await f.run(async () => {
  await f.newPage();
  await f.openFile({ name: 'oblique-step.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(stock)) }, 6);
  await f.page.getByRole('button', { name: 'View cube directions' }).click();
  await f.page.getByRole('menuitem', { name: 'Back right', exact: true }).click();
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  const before = await f.doc();
  await f.snapshot('01-original');
  const hud = f.page.getByRole('dialog', { name: 'Fillet', exact: true });
  for (const action of ['Cancel', 'Apply']) {
    f.phase = 'Preview and ' + action;
    assert.ok(await f.page.evaluate(name => window.__studioPickEdge(name), foot));
    await f.page.getByRole('button', { name: 'Fillet', exact: true }).click();
    await hud.getByLabel('Fillet radius mode', { exact: true }).selectOption('varying');
    await hud.getByLabel('Start radius', { exact: true }).fill('8');
    await hud.getByLabel('End radius (0: same)', { exact: true }).fill('5');
    await hud.locator('.status').filter({ hasText: /^preview$/ }).waitFor({ timeout: 90000 });
    await f.same(before);
    await f.snapshot('02-preview-' + action.toLowerCase());
    await hud.getByRole('button', { name: action, exact: true }).click();
    if (action === 'Cancel') await f.same(before);
  }
  await f.changed(before);
  await f.ready();
  const accepted = await f.doc(), feature = accepted.nodes.at(-1);
  assert.deepEqual(feature.edges, [foot]);
  assert.ok(feature.sigs?.[foot]);
  const ordered = [...feature.radii].sort((a, b) => a.at[0] - b.at[0]);
  assert.deepEqual(ordered.map(point => point.radius), [5, 8]);
  for (const [i, point] of ordered.entries()) {
    assert.ok(Math.hypot(point.at[0] - 15 * slope - i * 40, point.at[1] - 15, point.at[2] - 10) < 1e-9);
  }
  const applied = await f.snapshot('03-applied');
  await f.undo();
  await f.same(before);
  await f.redo();
  await f.same(accepted);
  const saved = await f.save('oblique-step-fillet');
  const opened = await f.freshOpen(saved.file, accepted, '04-reopened');
  assert.deepEqual(opened.bodies.bodies, applied.bodies.bodies);
});
