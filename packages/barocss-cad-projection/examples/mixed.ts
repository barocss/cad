import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { projectGeometry, projectGeometryFourViews, renderPng, renderSvg } from '@barocss/cad-projection';
import { mixedFixture } from './mixed-fixture.js';
const directory = resolve(process.argv[2] ?? '/tmp/cad-projection-mixed');
await mkdir(directory, { recursive: true });
const items = mixedFixture();
const camera = projectGeometry(items, { camera: { position: [160, -220, 180], target: [20, 0, 0], up: [0, 0, 1] } });
const four = projectGeometryFourViews(items);
for (const [name, document] of [['camera', camera], ['four', four]] as const) {
  await writeFile(resolve(directory, `mixed-${name}.svg`), renderSvg(document));
  await writeFile(resolve(directory, `mixed-${name}.png`), await renderPng(document));
  await writeFile(resolve(directory, `mixed-${name}-hidden.svg`), renderSvg(document, { hiddenLines: true }));
  await writeFile(resolve(directory, `mixed-${name}-hidden.png`), await renderPng(document, { hiddenLines: true }));
}
await writeFile(resolve(directory, 'mixed-receipt.json'), JSON.stringify({ complete: camera.complete, partial: camera.partial, coverage: camera.coverage, diagnostics: camera.diagnostics, notes: camera.notes }, null, 2) + '\n');
process.stdout.write(JSON.stringify({ directory, complete: camera.complete, items: items.length }) + '\n');
