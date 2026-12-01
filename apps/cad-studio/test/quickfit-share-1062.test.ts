import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { emptyDoc, prefixDoc, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { buildFullStudioUrl } from '../src/app/embedMode';
import {
  applyQuickFitOverrides,
  buildQuickFitShareUrl,
  cableAdapterDoc,
  isNamedQuickFitPreset,
  parseQuickFitUrl,
  quickFitPresetById,
  QUICK_FIT_PRESETS,
} from '../src/app/quickFitMode';
import { UI_COPY_LIMITS } from '../src/ui/cadContract';

const studioRoot = resolve(import.meta.dirname, '..');
const { build } = createRequire(join(studioRoot, 'package.json'))('esbuild') as typeof import('esbuild');

const renderQuickFit = await (async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'quickfit-share-1062-'));
  const outfile = join(outDir, 'bundle.mjs');
  try {
    await build({
      stdin: {
        contents: `
          import { createElement } from 'react';
          import { renderToStaticMarkup } from 'react-dom/server.edge';
          import { QuickFitModeView } from './src/ui/QuickFitModeView.tsx';
          export const render = (props) => renderToStaticMarkup(createElement(QuickFitModeView, props));
        `,
        resolveDir: studioRoot,
        loader: 'tsx',
      },
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'silent',
      alias: { '@': join(studioRoot, 'src') },
      plugins: [
        {
          name: 'stub-css',
          setup(b) {
            b.onResolve({ filter: /\.css$/ }, args => ({ path: args.path, namespace: 'empty-css' }));
            b.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({ contents: '', loader: 'js' }));
          },
        },
      ],
    });
    const mod = await import(pathToFileURL(outfile).href) as { render(props: unknown): string };
    return mod.render;
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
})();

function customParameterizedPartDoc(): StudioDoc {
  const doc = emptyDoc();
  doc.parameters = { flange_len: 58, flange_wid: 26, thickness: 5 };
  doc.nodes = [
    {
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [{ parameter: 'flange_len' }, { parameter: 'flange_wid' }],
    },
    { kind: 'extrude', sketch: 0, height: { parameter: 'thickness' } },
  ];
  return prefixDoc(doc, doc.nodes.length);
}

test('#1062: named presets build shareable URLs that round-trip to the same preset and parameters', () => {
  for (const preset of QUICK_FIT_PRESETS) {
    assert.equal(isNamedQuickFitPreset(preset.id), true);
  }

  const adapter = applyQuickFitOverrides(cableAdapterDoc(), { thickness: 7 });
  const shareUrl = buildQuickFitShareUrl('https://studio.barocss.dev/?mode=quickfit&preset=adapter&p.thickness=7', 'adapter', adapter.parameters);
  assert.ok(shareUrl, 'Named preset adapter must produce a share URL');

  const parsed = parseQuickFitUrl(new URL(shareUrl).search);
  assert.equal(parsed.active, true);
  assert.equal(parsed.preset, 'adapter');
  assert.equal(parsed.paramOverrides.thickness, 7);
  assert.equal(parsed.paramOverrides.plate_width, 72);
  assert.equal(parsed.paramOverrides.plate_depth, 32);

  // Fresh open from the shared URL reconstructs the same adapter preset with thickness = 7.
  const reopenedPreset = quickFitPresetById(parsed.preset!);
  assert.equal(reopenedPreset.fileName, 'Cable-Guide-Adapter');
  const reopenedDoc = applyQuickFitOverrides(reopenedPreset.build(), parsed.paramOverrides);
  assert.equal(reopenedDoc.parameters.thickness, 7);
  const ev = evaluateDoc(reopenedDoc, 0);
  assert.ok(ev.ok && ev.bodies.length > 0);
});

test('#1062: current/local parts decline URL sharing and never produce a preset-less link', () => {
  assert.equal(isNamedQuickFitPreset('current'), false);
  assert.equal(isNamedQuickFitPreset(null), false);
  assert.equal(isNamedQuickFitPreset(undefined), false);

  // Re-entered adapter marked as 'current' after Open Studio -> Quick-Fit Configure
  const reenteredAdapter = applyQuickFitOverrides(cableAdapterDoc(), { thickness: 7 });
  assert.equal(
    buildQuickFitShareUrl('https://studio.barocss.dev/', 'current', reenteredAdapter.parameters),
    null,
  );
  assert.equal(
    buildQuickFitShareUrl('https://studio.barocss.dev/', null, reenteredAdapter.parameters),
    null,
  );

  // Synthetic custom .bcad part with its own parameters
  const customPart = customParameterizedPartDoc();
  assert.equal(
    buildQuickFitShareUrl('https://studio.barocss.dev/', 'current', customPart.parameters),
    null,
  );

  // buildFullStudioUrl also never emits orphaned p.* overrides without a named preset
  const fullUrlForCurrent = buildFullStudioUrl('https://studio.barocss.dev/?embed=1', 'current', reenteredAdapter.parameters);
  assert.equal(fullUrlForCurrent, 'https://studio.barocss.dev/?mode=quickfit');
});

test('#1062: deliberate bare ?mode=quickfit and ?mode=configure start paths keep working', () => {
  const bare = parseQuickFitUrl('?mode=quickfit');
  assert.deepEqual(bare, { active: true, preset: null, paramOverrides: {} });

  const configure = parseQuickFitUrl('?mode=configure');
  assert.deepEqual(configure, { active: true, preset: null, paramOverrides: {} });
});

test('#1062: QuickFitModeView enables Share for named presets and declines cleanly for current parts', () => {
  const adapter = applyQuickFitOverrides(cableAdapterDoc(), { thickness: 7 });
  const evAdapter = evaluateDoc(adapter, 0);
  assert.ok(evAdapter.ok);

  const baseProps = {
    fileName: 'Cable-Guide-Adapter',
    doc: adapter,
    bodies: evAdapter.bodies,
    fresh: true,
    busy: false,
    viewport: 'VIEWPORT_MOCK',
    onSelectPreset() {},
    onChangeParameter() {},
    onApplyConfiguration() {},
    onReset() {},
    onCopyShareLink: () => true,
    onExportStep() {},
    onExportStl() {},
    onExportThreeMf() {},
    onExportBcad() {},
    onAskAi() {},
    onExitQuickFit() {},
  };

  const presetHtml = renderQuickFit({ ...baseProps, preset: 'adapter' });
  assert.match(presetHtml, /data-quickfit-share="preset"/);
  assert.doesNotMatch(presetHtml, /data-quickfit-current/);
  assert.doesNotMatch(presetHtml, /data-quickfit-handoff-note/);
  assert.match(presetHtml, />\.bcad</);

  const currentHtml = renderQuickFit({ ...baseProps, preset: 'current', onCopyShareLink: () => false });
  assert.match(currentHtml, /data-quickfit-share="unavailable"/);
  assert.match(currentHtml, /aria-disabled="true"/);
  assert.match(currentHtml, /data-quickfit-current/);
  assert.match(currentHtml, /Current part/);
  assert.match(currentHtml, /data-quickfit-handoff-note/);
  assert.match(currentHtml, /Share via \.bcad or STEP/);
  assert.match(currentHtml, />\.bcad</);

  // Verify QuickFitModeView tooltips respect the <= 60 char UI density budget.
  const viewSource = readFileSync(join(studioRoot, 'src/ui/QuickFitModeView.tsx'), 'utf8');
  for (const match of viewSource.matchAll(/title="([^"]*)"/g)) {
    assert.ok(
      match[1].length <= UI_COPY_LIMITS.tooltipDescMaxChars,
      `Tooltip exceeds ${UI_COPY_LIMITS.tooltipDescMaxChars} chars: ${match[1]}`,
    );
  }
});
