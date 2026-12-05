import assert from 'node:assert/strict';
import { createFlow } from './flow-helper.mjs';

const f = await createFlow({
  name: 'sew-unmatched-count', output: process.argv[2], envFrozen: 'SEW_UNMATCHED_COUNT_FROZEN',
  qualification: 'Preview the real automatic Sew refusal and explicit weld-tolerance recovery',
});
const raw = [
  ['bottom', [[[0,0,0],[10,0,0]],[[0,10,0],[10,10,0]]]],
  ['roof', [[[0,0,10],[10,0,10]],[[0,10,10],[10,10,10]]]],
  ['near', [[[0,0,0],[0,0,10]],[[10,0,0],[10,0,10]]]],
  ['far', [[[0,10,0],[0,10,10]],[[10,10,0],[10,10,10]]]],
  ['left', [[[0,0,0],[0,0,10]],[[0,10,0],[0,10,10]]]],
  ['right', [[[10,0,0],[10,0,10]],[[10,10,0],[10,10,10]]]],
];
const shape = raw.map(([name, points]) => [name, name === 'roof' ? points.map(row => row.map(([x,y,z]) => [x,y,z + 0.02])) : points]);
const contents = '@model threshold { version:0; length-unit:mm;\n' + shape.map(([name, points]) =>
  `@surface #${name} { type:nurbs; degree-u:1; degree-v:1; knots-u:[-2,-2,6,6]; knots-v:[1,1,7,7]; control-points:${JSON.stringify(points)}; weights:[[1,1],[1,1]]; }`).join('\n') + '\n}';
const source = {
  format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {}, nodes: [], outputs: {}, nextId: 2,
  direct: { sources: { src_1: contents }, objects: shape.map(([name], index) => ({
    id: `obj_${index + 1}`, name: name.charAt(0).toUpperCase() + name.slice(1), source: 'src_1', geometry: name,
  })) },
};
await f.run(async () => {
  await f.newPage();
  await f.page.getByLabel('Model file', { exact: true }).setInputFiles({
    name: 'six-panel-weld-gap.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(source)),
  });
  await f.same(source);
  const direct = f.page.getByRole('complementary', { name: 'Direct geometry', exact: true });
  for (const [i, object] of source.direct.objects.entries()) {
    const row = f.page.locator('.ol.direct').filter({ hasText: object.name });
    await row.click({ modifiers: i ? ['Shift'] : [] });
  }
  await direct.getByRole('button', { name: 'Sew into a body', exact: true }).click();
  const hud = f.page.getByRole('dialog', { name: 'Sew', exact: true });
  const tol = hud.getByLabel('Tolerance (0: automatic)', { exact: true });
  const apply = hud.getByRole('button', { name: 'Apply', exact: true });
  await tol.fill('0');
  await hud.locator('.status.error').waitFor();
  const overlay = f.page.locator('[data-error-diagnostic-callout="SEW_UNMATCHED_EDGES"]');
  await overlay.getByText('Sew: 8 unmatched edges', { exact: true }).waitFor();
  assert.match(await overlay.innerText(), /Unmatched edges: 8/);
  assert.match(await overlay.innerText(), /Required unmatched edges: 0/);
  assert.doesNotMatch(await overlay.innerText(), /8 mm|Safe max|Requested/);
  const notice = hud.locator('.hud-error');
  assert.match(await notice.innerText(), /Unmatched edges: 8/);
  assert.match(await notice.innerText(), /Required unmatched edges: 0/);
  assert.equal(await apply.isEnabled(), false);
  await f.same(source);
  await f.snapshot('01-automatic-refuses-eight-unmatched');
  await tol.fill('0.03');
  await hud.locator('.status.ok').waitFor();
  await apply.click();
  await f.changed(source);
  assert.equal((await f.doc()).nodes[0].tolerance, 0.03);
  await f.page.getByText(/1 solid/).first().waitFor({ timeout: 15000 });
  await f.snapshot('02-explicit-003mm-recovers-solid');
});
