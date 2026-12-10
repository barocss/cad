import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const appDir = resolve(import.meta.dirname, '..');

test('SectionPlanePanel renders Display Cut controls, axis presets, clarity caption, and error alert (#2917)', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'cad-viewer-section-panel-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const outfile = join(temp, 'panel.cjs');
  await build({
    absWorkingDir: appDir,
    stdin: {
      contents: `
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  SectionPlanePanel,
  SECTION_AXIS_PRESETS,
  sectionAxisIdForNormal,
  normalForSectionAxis,
} from './src/SectionPlanePanel.tsx';

export { SECTION_AXIS_PRESETS, sectionAxisIdForNormal, normalForSectionAxis };
export function renderPanel(props) {
  return renderToStaticMarkup(React.createElement(SectionPlanePanel, props));
}
`,
      resolveDir: appDir,
      loader: 'tsx',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    alias: { '@': resolve(appDir, 'src') },
    outfile,
  });

  const require = createRequire(import.meta.url);
  const mod = require(outfile);

  assert.equal(mod.SECTION_AXIS_PRESETS.length, 6);
  assert.equal(mod.sectionAxisIdForNormal([0, 0, -1]), '-z');
  assert.deepEqual(mod.normalForSectionAxis('+y'), [0, 1, 0]);

  const offHtml = mod.renderPanel({
    plane: null,
    disabled: false,
    error: '',
    onApply() {},
    onClear() {},
  });
  assert.match(offHtml, /Display Cut/);
  assert.match(offHtml, /Enable/);
  assert.match(offHtml, /Display cut only/);
  assert.doesNotMatch(offHtml, /role="alert"/);

  const activeHtml = mod.renderPanel({
    plane: { normal: [0, 0, 1], offsetMM: 12.5 },
    disabled: false,
    error: 'Invalid offset',
    onApply() {},
    onClear() {},
  });
  assert.match(activeHtml, /aria-pressed="true"/);
  assert.match(activeHtml, />Off</);
  assert.match(activeHtml, /12\.5/);
  assert.match(activeHtml, /role="alert"/);
  assert.match(activeHtml, /Invalid offset/);
});

test('controller.js sectionGeneration invalidates PNG capture even when section plane is toggled and reverted (#2917)', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'cad-viewer-section-ctrl-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const outfile = join(temp, 'guard.mjs');
  await writeFile(outfile, '');

  // Verify createPngExport rejects stale captures when generation changes even if frameGuard matches.
  const bundle = await build({
    absWorkingDir: appDir,
    entryPoints: [resolve(appDir, 'png-export.js')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
  });
  const mod = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));

  let gen = 1;
  let resolvePixels;
  const statuses = [];
  const fakeViewer = {
    readPixels() {
      return new Promise(r => { resolvePixels = r; });
    },
  };
  const fakeCanvas = { width: 2, height: 2 };
  const exporter = mod.createPngExport({
    viewer: fakeViewer,
    canvas: fakeCanvas,
    isLoaded: () => true,
    frameGuard: () => 'same-guard',
    generation: () => gen,
    onChange: s => statuses.push(s),
  });

  const exportPromise = exporter.exportImage();
  // Simulate toggling display cut ON and immediately back OFF during readPixels()
  gen += 2;
  resolvePixels(new Uint8Array(16));
  await exportPromise;

  const finalStatus = statuses.at(-1);
  assert.equal(finalStatus?.busy, false);
  assert.match(finalStatus?.status ?? '', /changed|again|discard/i, 'toggling and reverting section plane during capture must discard stale PNG');
});
