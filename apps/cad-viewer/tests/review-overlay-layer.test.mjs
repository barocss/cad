import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../../../', import.meta.url);
const built = await build({
  stdin: {
    contents: `
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { createReviewOverlayController } from '@barocss/viewer/review';
import { ReviewOverlayLayer } from './apps/cad-viewer/src/review/ReviewOverlayLayer.tsx';
export { createElement, renderToStaticMarkup, createReviewOverlayController, ReviewOverlayLayer };
`,
    resolveDir: root.pathname,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  jsx: 'automatic',
  write: false,
  plugins: [{
    name: 'own-source',
    setup(builder) {
      builder.onResolve({ filter: /^@barocss\// }, async ({ path }) => {
        const parts = path.split('/');
        const directory = new URL('packages/barocss-' + parts[1] + '/', root);
        const manifest = JSON.parse(await readFile(new URL('package.json', directory), 'utf8'));
        const entry = manifest.exports[parts.length === 2 ? '.' : './' + parts.slice(2).join('/')];
        return { path: new URL(typeof entry === 'string' ? entry : entry.import, directory).pathname };
      });
    },
  }],
});

const tempDir = await mkdtemp(`${tmpdir()}/cad-viewer-review-overlay-`);
const modulePath = `${tempDir}/overlay.mjs`;
await writeFile(modulePath, built.outputFiles[0].contents);
const { createElement, renderToStaticMarkup, createReviewOverlayController, ReviewOverlayLayer } = await import(pathToFileURL(modulePath).href);
test.after(async () => { await rm(tempDir, { recursive: true, force: true }); });

test('ReviewOverlayLayer renders spatial pins, measurement leader badges, and ghost split divider from @barocss/viewer/review', () => {
  const controller = createReviewOverlayController();
  controller.addPin({ id: 'p1', anchorMM: [0, 0, 0], title: 'Boss check', severity: 'issue' });
  controller.addMeasurement({ id: 'm1', firstMM: [-40, 0, 0], secondMM: [40, 0, 0], unit: 'mm' });
  controller.setGhostDiff({ active: true, mode: 'split', splitRatio: 0.5 });

  const camera = { eye: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fovY: 60, near: 0.01, far: 100 };
  const html = renderToStaticMarkup(createElement(ReviewOverlayLayer, { controller, camera, width: 800, height: 600 }));

  assert.match(html, /data-testid="review-overlay-layer"/);
  assert.match(html, /data-review-pin="p1"/);
  assert.match(html, /data-review-measurement="m1"/);
  assert.match(html, /80 mm/);
  assert.match(html, /data-testid="review-ghost-split"/);
  assert.match(html, />Before</);
  assert.match(html, />After</);
});
