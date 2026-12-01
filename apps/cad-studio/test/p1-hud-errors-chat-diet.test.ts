import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { solveShape, type Polygon } from '@barocss/cad-model/sketch/rules';
import { AUTONOMY_MODES } from '../src/app/autonomyModes';
import { UI_COPY_LIMITS } from '../src/ui/cadContract';
import { sketchStatus } from '../src/ui/sketchSettledStatus';
import { ViewDisplayControls } from '../src/ui/ViewDisplayControls';
import { createValueStore } from '../src/state/valueStore';

test('ViewDisplayControls keeps all hover tooltips concise (<= 60 chars)', () => {
  const html = renderToStaticMarkup(
    createElement(ViewDisplayControls, {
      doc: emptyDoc(),
      viewport: { current: null },
      cornerRight: { current: null },
      display: {
        displayOpen: true,
        setDisplayOpen: () => {},
        displayMode: 'shaded-with-edges',
        setDisplayMode: () => {},
        effectiveDisplayMode: 'shaded-with-edges',
        clearDisplayModeFailure: () => {},
        isolatedInstances: undefined,
        setIsolatedInstances: () => {},
        isolationSelection: undefined,
      },
      view: {
        ortho: false,
        sketching: true,
        wheelZoom: { enabled: false, persistent: false, set: () => {} },
        sketchReopenCamera: { enabled: false, persistent: false, set: () => {} },
        fitActiveSketch: () => {},
        ao: true,
        setAo: () => {},
        theme: 'dark',
        setTheme: () => {},
        rendering: false,
        printing: false,
        viewBackend: 'webgpu',
      },
      section: {
        section: null,
        documentSession: 0,
        setSection: () => {},
        sectionHatchOn: false,
        setSectionHatchOn: () => {},
        sectionBox: { min: [0, 0, 0], max: [10, 10, 10] },
        sectionFacePick: null,
        setSectionFacePick: () => {},
        sketchSection: () => {},
        cameraEye: () => [0, 0, 100] as [number, number, number],
      },
      analysis: {
        analysis: null,
        setAnalysis: () => {},
        mapKind: null,
        setMapKind: () => {},
        mapLegend: null,
        mapScope: { kind: 'whole' } as unknown as Parameters<typeof ViewDisplayControls>[0]['analysis']['mapScope'],
        mapHover: null,
        setMapHover: () => {},
        mouldResult: null,
        mouldSpread: 0,
        setMouldSpread: () => {},
      },
      picking: {
        pickFilter: 'all',
        cyclePickFilter: () => {},
        snapStep: 1,
        cycleSnapStep: () => {},
        setSelection: () => {},
      },
      explodeStore: createValueStore(0),
    }),
  );

  for (const attr of ['data-tip-desc', 'title'] as const) {
    for (const match of html.matchAll(new RegExp(`${attr}="([^"]*)"`, 'g'))) {
      assert.ok(
        match[1].length <= UI_COPY_LIMITS.tooltipDescMaxChars,
        `ViewDisplayControls ${attr} too long (${match[1].length}): ${match[1]}`,
      );
    }
  }
  assert.doesNotMatch(html, /browser storage is unavailable\./);
});

test('sketchStatus outputs compact DOF and redundancy status without tail essays', () => {
  const shape: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [40, 0], [40, 20], [0, 20]],
    hv: { h: [0, 2], v: [1, 3] },
  };
  const under = sketchStatus(shape, solveShape(shape));
  assert.match(under.text, /^Under-defined · \d+ DOF$/);
  assert.equal(under.warn, true);

  const locked: Polygon = { ...shape, lengths: { 0: 40, 1: 20 } };
  assert.deepEqual(sketchStatus(locked, solveShape(locked)), { text: 'Fully defined', warn: false });
});

test('packages/barocss-cad-model errors.ts keeps all hint templates <= 120 chars', () => {
  const errorsPath = resolve(import.meta.dirname, '../../../packages/barocss-cad-model/src/engine/errors.ts');
  const src = readFileSync(errorsPath, 'utf8');
  const longHints: { line: number; len: number; text: string }[] = [];
  const rx = /hint:\s*(["'`])((?:\\.|(?!\1).)*)\1/g;
  src.split('\n').forEach((lineText, idx) => {
    for (const match of lineText.matchAll(rx)) {
      const renderedEstimate = match[2].replace(/\$\{[^}]+\}/g, 'value');
      if (renderedEstimate.length > 120) {
        longHints.push({ line: idx + 1, len: renderedEstimate.length, text: renderedEstimate });
      }
    }
  });
  assert.deepEqual(longHints, []);
});

test('AUTONOMY_MODES descriptions stay concise', () => {
  for (const mode of AUTONOMY_MODES) {
    assert.ok(mode.description.length <= 65, `${mode.label} description too long (${mode.description.length})`);
  }
});
