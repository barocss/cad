import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createFlow } from './flow-helper.mjs';

const f = await createFlow({
  name: 'interference-native-bounds',
  envFrozen: 'INTERFERENCE_BOUNDS_SOURCE_FROZEN',
  output: process.argv[2],
  initialFiles: ['apps/cad-studio/src/app/checkInterference.ts'],
  requiredFrozen: ['apps/cad-studio/src/app/checkInterference.ts'],
  qualification: '#1499: detect analytic overlap outside sampled display bounds',
  limits: ['Studio Chrome/WebGPU, production worker, no physical fit or external CAD test.'],
  studioOriginOnly: true,
  snapshotExtra: () => ({
    dirty: !!document.querySelector('[aria-label="Unsaved changes"]'),
    undoRedo: ['Undo', 'Redo'].map(name => document.querySelector('button[aria-label="' + name + '"]').disabled),
  }),
  inspectorSource: `
import { cylinderPart, withNode } from '@barocss/cad-model/engine/doc';
const x = JSON.parse(process.argv[3]);
const base = withNode(cylinderPart(20, 30), {
  kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'z', angle: 2, pivot: [0, 0, 0],
});
const sketch = withNode(base, { kind: 'sketch', profile: 'rectangle', min: [x, -5], max: [25, 5] });
console.log(JSON.stringify(withNode(sketch, { kind: 'extrude', sketch: sketch.nodes.length - 1, height: 30 })));
`,
});
const check = async (label, before, expected) => {
  f.phase = label;
  await f.command('Interference');
  const panel = f.page.getByRole('complementary', { name: 'Interference', exact: true });
  await panel.getByText(expected).waitFor();
  assert.equal(await panel.getByText(/check failed|check incomplete/).count(), 0);
  const after = await f.snapshot(label);
  for (const key of ['doc', 'bodies', 'history', 'dirty', 'undoRedo']) assert.deepEqual(after[key], before[key], key);
  await panel.getByRole('button', { name: 'Close interference', exact: true }).click();
};

await f.run(async () => {
  await f.newPage();
  for (const [label, x, result] of [
    ['shallow-clash', 19.994, /0\.1 mm³/],
    ['true-gap', 20.01, 'No bodies overlap.'],
    ['deep-clash', 19.85, /14\.7 mm³/],
  ]) {
    const doc = await f.inspect(label + '-fixture', {}, x);
    const file = join(f.output, label + '-input.bcad');
    await writeFile(file, JSON.stringify(doc));
    await f.openFile(file, doc.nodes.length);
    await f.same(doc);
    await check(label, await f.snapshot(label + '-before'), result);
    if (label === 'shallow-clash') {
      const saved = await f.save('shallow-clash-saved');
      const before = await f.freshOpen(saved.file, saved.doc, 'shallow-clash-reopened');
      await check('shallow-clash-rechecked', before, result);
    }
  }
});
