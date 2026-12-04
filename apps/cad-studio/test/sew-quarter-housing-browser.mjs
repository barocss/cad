import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const output = process.argv[2];
const flow = await createFlow({
  name: 'sew-quarter-housing', envFrozen: 'SEW_QUARTER_FROZEN', output,
  qualification: 'Sew an inside rectangular trim on a rational quarter-cylinder wall.',
  initialFiles: [
    'apps/cad-studio/test/sew-quarter-housing-browser.mjs',
    'packages/barocss-cad-model/src/engine.ts',
    'packages/barocss-cad-model/src/engine/direct.ts',
    'packages/barocss-cad-model/src/engine/sew.ts',
    'packages/barocss-cad-model/src/engine/sewTrim.ts',
  ],
  inspectorSource: `import { quarterHousing } from '../../packages/barocss-cad-model/test/sew-quarter-fixture';
    console.log(JSON.stringify(quarterHousing()));`,
});
await flow.run(async () => {
  const seed = await flow.inspect('housing-seed', {});
  const file = join(output, 'housing.bcad');
  await writeFile(file, JSON.stringify(seed));
  await flow.newPage();
  await flow.openFile(file, 0);
  await flow.same(seed);
  const panel = flow.page.getByRole('complementary', { name: 'Direct geometry', exact: true });
  const hud = flow.page.getByRole('dialog', { name: 'Sew', exact: true });
  const tolerance = 'Tolerance (0: automatic)';
  async function preview() {
    for (const [i, object] of seed.direct.objects.entries()) {
      await flow.page.locator('.ol.direct').filter({ hasText: object.name }).click({ modifiers: i ? ['Shift'] : [] });
    }
    await panel.getByLabel(tolerance, { exact: true }).fill('0.00001');
    await panel.getByRole('button', { name: 'Sew into a body' }).click();
    await hud.locator('.status.ok').waitFor();
    await flow.same(seed);
  }
  await preview();
  await flow.snapshot('quarter-preview');
  await hud.getByRole('button', { name: 'Cancel', exact: true }).click();
  await flow.same(seed);
  await preview();
  await hud.getByRole('button', { name: 'Apply', exact: true }).click();
  await flow.changed(seed);
  const made = await flow.doc();
  assert.equal(made.nodes.at(-1).kind, 'sew');
  assert.deepEqual(made.nodes.at(-1).surfaces[0].knotsV, [.25, .25, .75, .75]);
  assert.deepEqual(made.direct.objects[0].trims, seed.direct.objects[0].trims);
  await flow.undo(); await flow.same(seed);
  await flow.redo(); await flow.same(made);
  const saved = await flow.save('sewn-housing');
  await flow.freshOpen(saved.file, made, 'quarter-reopened');
  await flow.openFeatureEditor(0, 'Sew');
  await flow.editor().getByLabel(tolerance, { exact: true }).fill('0.00002');
  await flow.applyEditor(made, 'quarter-edited');
  const edited = await flow.doc();
  assert.equal(edited.nodes[0].tolerance, .00002);
  assert.deepEqual(edited.nodes[0].surfaces, made.nodes[0].surfaces);
  const bodies = await flow.page.evaluate(() => window.__studioBodies().bodies);
  assert.equal(bodies.length, 1);
  assert.ok(Math.abs(bodies[0].volume - 50*Math.PI) < .05);

  flow.phase = 'Unsupported triangular trim preserves the accepted document';
  const unsupported = structuredClone(seed);
  unsupported.direct.objects[0].trims[0].uv.pop();
  const unsupportedFile = join(output, 'triangular-trim.bcad');
  await writeFile(unsupportedFile, JSON.stringify(unsupported));
  await flow.freshOpen(unsupportedFile, unsupported, 'triangular-trim');
  for (const [i, object] of unsupported.direct.objects.entries()) {
    await flow.page.locator('.ol.direct').filter({ hasText: object.name }).click({ modifiers: i ? ['Shift'] : [] });
  }
  const trimPanel = flow.page.getByRole('complementary', { name: 'Direct geometry', exact: true });
  assert.equal(await trimPanel.getByRole('button', { name: 'Sew into a body' }).isDisabled(), true);
  const warning = await trimPanel.locator('#direct-sew-trims').textContent();
  assert.match(warning, /1\. Radius wall/);
  assert.match(warning, /Untrim removes all trim boundaries, including openings/);
  assert.equal(await flow.page.getByRole('dialog', { name: 'Sew', exact: true }).count(), 0);
  await flow.same(unsupported);
});
